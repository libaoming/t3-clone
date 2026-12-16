import type { PermissionMode } from "@t3-clone/shared";
import { spawnAgentProcess, truncateOutput } from "./process";
import type { AgentRunHandle, AgentRunOptions } from "./types";

/**
 * 工作台的三种权限模式对应到 Codex 的沙箱。
 * 前两种不弹出审批，因为 exec 模式下没有人能回答；超出沙箱的操作会直接失败。
 */
const PERMISSION_ARGS: Record<PermissionMode, string[]> = {
  plan: ["--sandbox", "read-only", "-c", 'approval_policy="never"'],
  acceptEdits: ["--sandbox", "workspace-write", "-c", 'approval_policy="never"'],
  auto: ["--approve-for-me"],
};

const isLoginError = (message: string) =>
  /missing bearer|401 unauthorized|not logged in|refresh token/i.test(message);

/** 把 Codex 的报错写成“发生了什么，下一步做什么”。判断可能出错，所以总是附上原始报错 */
function explainCodexError(message: string): string {
  const original = `原始报错：${message.slice(0, 500)}`;
  if (isLoginError(message)) {
    return `Codex 没有登录，或登录已过期。请在终端运行 codex login，登录后重新发送。${original}`;
  }
  if (/\bmodel\b[^\n]{0,80}(is not supported|does not exist)/i.test(message)) {
    const where = process.env.T3_CLONE_CODEX_MODEL
      ? "把启动时设置的 T3_CLONE_CODEX_MODEL"
      : "打开 ~/.codex/config.toml，把 model";
    return `Codex 现在设置的模型不能用。请${where} 换成账号可用的模型。${original}`;
  }
  if (/usage limit|insufficient_quota|exceeded your current quota/i.test(message)) {
    return `Codex 的额度用完了，请等额度恢复后重新发送。${original}`;
  }
  return `Codex 出错了，可以重新发送试试。${original}`;
}

/**
 * Codex CLI 适配器：
 * 负责拉起 `codex exec --json`，把它的事件流归一化成工作台统一的回调事件。
 * 与 Claude 的差别：文字一段一段地来，不是逐字；也不报告费用和模型名。
 */
export function spawnCodexTurn(options: AgentRunOptions): AgentRunHandle {
  const model = process.env.T3_CLONE_CODEX_MODEL || undefined;
  const args = [
    "exec",
    "--json",
    // 目录是用户在工作台里亲自选的，不要求它是 git 仓库
    "--skip-git-repo-check",
    ...PERMISSION_ARGS[options.permissionMode],
    ...(model ? ["--model", model] : []),
    ...(options.sessionId ? ["resume", options.sessionId] : []),
    // 提示词从标准输入读，避免以横线开头或恰好是子命令名时被误解
    "-",
  ];

  const startedAt = Date.now();
  let settled = false;
  let lastError: string | undefined;
  let loginErrors = 0;
  let stderr = "";
  /** 上一个条目的类型。连续两段同类文字之间要另起一段 */
  let lastItemType: unknown;

  const settle = (error?: string) => {
    if (settled) return;
    settled = true;
    options.onResult?.({
      isError: error !== undefined,
      resultText: error === undefined ? undefined : explainCodexError(error),
      durationMs: Date.now() - startedAt,
    });
  };

  /** 又开始正常干活，说明之前的连接错误已经恢复 */
  const clearErrors = () => {
    lastError = undefined;
    loginErrors = 0;
  };

  const handleItem = (phase: unknown, item: Record<string, unknown>) => {
    const id = String(item.id);

    if (item.type === "agent_message" || item.type === "reasoning") {
      if (phase !== "item.completed" || typeof item.text !== "string" || !item.text) return;
      clearErrors();
      const text = lastItemType === item.type ? `\n\n${item.text}` : item.text;
      lastItemType = item.type;
      if (item.type === "reasoning") options.onThinkingDelta?.(text);
      else options.onTextDelta?.(text);
      return;
    }

    const tool = describeTool(item);
    if (!tool) return;
    clearErrors();
    lastItemType = item.type;
    options.onToolStart?.({ type: "tool_call", id, ...tool, status: "running" });
    if (phase === "item.completed") {
      options.onToolResult?.({
        toolUseId: id,
        output: truncateOutput(toolOutput(item)),
        isError: item.status === "failed" || item.status === "declined",
      });
    }
  };

  const handle = spawnAgentProcess({
    bin: process.env.T3_CLONE_CODEX_BIN || "codex",
    args,
    cwd: options.cwd,
    stdin: options.prompt,
    onStderr: (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
      options.onStderr?.(chunk);
    },
    onEvent: (event) => {
      switch (event.type) {
        case "thread.started":
          if (typeof event.thread_id === "string") {
            options.onInit?.({ sessionId: event.thread_id, model });
          }
          break;

        case "item.started":
        case "item.updated":
        case "item.completed":
          if (event.item && typeof event.item === "object") {
            handleItem(event.type, event.item as Record<string, unknown>);
          }
          break;

        case "error":
          if (typeof event.message !== "string" || !event.message) break;
          lastError = event.message;
          if (isLoginError(lastError)) loginErrors++;
          // 没登录时它会反复重连一分钟以上，直接告诉用户。
          // 登录过期时它可能自己刷新成功，所以第二次才算
          if (/missing bearer/i.test(lastError) || loginErrors >= 2) {
            settle(lastError);
            handle.cancel();
          }
          break;

        case "turn.failed": {
          const error = event.error as { message?: unknown } | undefined;
          settle(String(error?.message ?? lastError ?? "没有说明原因"));
          handle.finishSoon();
          break;
        }

        case "turn.completed":
          settle();
          handle.finishSoon();
          break;
      }
    },
  });

  return {
    pid: handle.pid,
    cancel: handle.cancel,
    done: handle.done.then((result) => {
      // 没有收尾事件就退出，不能当成完成
      const reason = lastError || (result.exitCode !== 0 && stderr.trim());
      if (reason || result.exitCode === 0) settle(reason || "回合没有正常结束");
      return result;
    }),
  };
}

/** 工具名沿用 Claude 的叫法，同一种操作在界面上看起来一样 */
function describeTool(item: Record<string, unknown>): { name: string; input: unknown } | null {
  switch (item.type) {
    case "command_execution":
      return { name: "Bash", input: { command: item.command } };
    case "file_change": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes.map((change: { path?: unknown }) => String(change?.path));
      return { name: "Edit", input: { path: paths.join(", "), changes } };
    }
    case "mcp_tool_call":
      return { name: `${item.server}.${item.tool}`, input: item.arguments ?? {} };
    case "web_search":
      return { name: "WebSearch", input: { query: item.query } };
    case "todo_list":
      return { name: "TodoWrite", input: { items: item.items } };
    default:
      // 包括 type 为 error 的条目：那是配置警告，不代表回合失败
      return null;
  }
}

function toolOutput(item: Record<string, unknown>): string {
  if (typeof item.aggregated_output === "string") return item.aggregated_output;
  const detail = item.error ?? item.result;
  if (detail == null) return "";
  return typeof detail === "string" ? detail : JSON.stringify(detail, null, 2);
}
