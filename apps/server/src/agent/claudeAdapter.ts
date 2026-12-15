import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { Readable } from "node:stream";
import type { PermissionMode, ToolCallBlock } from "@t3-clone/shared";

export interface ClaudeRunOptions {
  cwd: string;
  prompt: string;
  sessionId?: string | null;
  permissionMode: PermissionMode;
  onInit?: (info: { sessionId?: string; model?: string }) => void;
  onThinkingDelta?: (delta: string) => void;
  onTextDelta?: (delta: string) => void;
  onToolStart?: (toolCall: ToolCallBlock) => void;
  onToolResult?: (result: {
    toolUseId: string;
    output: string;
    isError: boolean;
  }) => void;
  onResult?: (summary: {
    resultText?: string;
    durationMs?: number;
    costUsd?: number;
    isError: boolean;
    sessionId?: string;
  }) => void;
  onStderr?: (chunk: string) => void;
}

export interface ClaudeRunHandle {
  cancel: () => void;
  done: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>;
}

/** 取消后等待 claude 自行退出的时间，超时则强杀 */
const KILL_GRACE_MS = 2000;
/** claude 退出后，等待管道里剩余输出的时间 */
const DRAIN_MS = 300;

const MAX_TOOL_OUTPUT_CHARS = 16000;

function formatToolResultContent(content: unknown): string {
  if (typeof content === "string") {
    return truncate(content);
  }
  if (Array.isArray(content)) {
    const parts = content
      .map((item) => {
        if (typeof item === "string") return item;
        if (
          item &&
          typeof item === "object" &&
          "text" in item &&
          typeof item.text === "string"
        ) {
          return item.text;
        }
        return JSON.stringify(item);
      })
      .filter(Boolean);
    return truncate(parts.join("\n"));
  }
  if (content == null) return "";
  return truncate(JSON.stringify(content, null, 2));
}

/**
 * 解除解析回调，继续读取但丢弃内容。
 * 不能直接关掉读端，否则留在后台的进程会写入失败而退出。
 */
function discardOutput(stream: Readable | null) {
  if (!stream || stream.destroyed) return;
  stream.removeAllListeners("data");
  stream.resume();
}

function truncate(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（输出过长，已截断）`;
}

/**
 * Claude Code CLI 适配器：
 * 负责拉起 `claude -p --output-format stream-json` 子进程，
 * 按行解析 NDJSON 事件流，并归一化成工作台统一的回调事件。
 */
export function spawnClaudeTurn(options: ClaudeRunOptions): ClaudeRunHandle {
  const bin = process.env.T3_CLONE_CLAUDE_BIN ?? "claude";
  const args = [
    "-p",
    options.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    options.permissionMode,
  ];

  if (options.sessionId) {
    args.push("--resume", options.sessionId);
  }

  // 清除可能干扰子进程运行的宿主环境变量
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CLAUDECODE;

  const child: ChildProcess = spawn(bin, args, {
    cwd: options.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    // 独立进程组：取消时能连同 claude 启动的工具进程一起结束
    detached: process.platform !== "win32",
  });

  let finished = false;
  let lines: readline.Interface | undefined;

  if (child.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      options.onStderr?.(chunk);
    });
  }

  // 按行读取 stdout 的 NDJSON，天然处理 TCP/Pipe 拆包与粘包问题
  if (child.stdout) {
    lines = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });

    lines.on("line", (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;

      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        // 忽略非 JSON 日志行
        return;
      }

      handleRawClaudeEvent(event, options);
    });
  }

  let cancelled = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;

  const killGroup = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch {
      // 进程组已经不存在
    }
  };

  const cancel = () => {
    // claude 自己退出后，后代可能还在，所以只看回合是否已收尾
    if (cancelled || finished) return;
    cancelled = true;
    killGroup("SIGTERM");
    killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
  };

  const done = new Promise<{
    exitCode: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(killTimer);
      clearTimeout(drainTimer);
      // 只在用户取消时清理后代；正常结束的回合可能有意留下后台进程
      if (cancelled) {
        killGroup("SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
      } else {
        lines?.close();
        discardOutput(child.stdout);
        discardOutput(child.stderr);
      }
      resolve({ exitCode, signal });
    };

    child.once("error", (err) => {
      clearTimeout(killTimer);
      reject(err);
    });
    // close 要等所有继承管道的后代退出，可能永远不来，所以 exit 后限时等待
    child.once("exit", (exitCode, signal) => {
      drainTimer = setTimeout(() => finish(exitCode, signal), DRAIN_MS);
    });
    child.once("close", finish);
  });

  return { cancel, done };
}

function handleRawClaudeEvent(
  raw: Record<string, unknown>,
  options: ClaudeRunOptions,
) {
  const type = raw.type;

  // 1. 初始化事件：拿到 session_id（用于后续 --resume）和当前模型名
  if (type === "system" && raw.subtype === "init") {
    options.onInit?.({
      sessionId: typeof raw.session_id === "string" ? raw.session_id : undefined,
      model: typeof raw.model === "string" ? raw.model : undefined,
    });
    return;
  }

  // 2. 增量流式事件（token 级 thinking / text / tool_use 启动）
  if (type === "stream_event" && raw.event && typeof raw.event === "object") {
    const ev = raw.event as Record<string, unknown>;

    if (
      ev.type === "content_block_start" &&
      ev.content_block &&
      typeof ev.content_block === "object"
    ) {
      const block = ev.content_block as Record<string, unknown>;
      if (
        block.type === "tool_use" &&
        typeof block.id === "string" &&
        typeof block.name === "string"
      ) {
        options.onToolStart?.({
          type: "tool_call",
          id: block.id,
          name: block.name,
          input: block.input ?? {},
          status: "running",
        });
      }
      return;
    }

    if (
      ev.type === "content_block_delta" &&
      ev.delta &&
      typeof ev.delta === "object"
    ) {
      const delta = ev.delta as Record<string, unknown>;
      if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        options.onThinkingDelta?.(delta.thinking);
      } else if (delta.type === "text_delta" && typeof delta.text === "string") {
        options.onTextDelta?.(delta.text);
      }
    }
    return;
  }

  // 3. 完整 assistant 块：补充 tool_use 的完整参数 input JSON
  if (type === "assistant" && raw.message && typeof raw.message === "object") {
    const message = raw.message as Record<string, unknown>;
    if (Array.isArray(message.content)) {
      for (const item of message.content) {
        if (!item || typeof item !== "object") continue;
        const block = item as Record<string, unknown>;
        if (
          block.type === "tool_use" &&
          typeof block.id === "string" &&
          typeof block.name === "string"
        ) {
          options.onToolStart?.({
            type: "tool_call",
            id: block.id,
            name: block.name,
            input: block.input ?? {},
            status: "running",
          });
        }
      }
    }
    return;
  }

  // 4. user 事件中携带工具执行结果（tool_result）
  if (type === "user" && raw.message && typeof raw.message === "object") {
    const message = raw.message as Record<string, unknown>;
    if (Array.isArray(message.content)) {
      for (const item of message.content) {
        if (!item || typeof item !== "object") continue;
        const block = item as Record<string, unknown>;
        if (
          block.type === "tool_result" &&
          typeof block.tool_use_id === "string"
        ) {
          options.onToolResult?.({
            toolUseId: block.tool_use_id,
            output: formatToolResultContent(block.content),
            isError: Boolean(block.is_error),
          });
        }
      }
    }
    return;
  }

  // 5. 最终结果汇总事件（耗时、费用、终态文本）
  if (type === "result") {
    options.onResult?.({
      resultText: typeof raw.result === "string" ? raw.result : undefined,
      durationMs:
        typeof raw.duration_ms === "number" ? raw.duration_ms : undefined,
      costUsd:
        typeof raw.total_cost_usd === "number" ? raw.total_cost_usd : undefined,
      isError: Boolean(raw.is_error) || raw.subtype === "error",
      sessionId:
        typeof raw.session_id === "string" ? raw.session_id : undefined,
    });
  }
}
