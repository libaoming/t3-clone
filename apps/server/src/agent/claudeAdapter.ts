import { spawnAgentProcess, truncateOutput as truncate } from "./process";
import type { AgentRunHandle, AgentRunOptions } from "./types";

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

/** claude 自己的提示是 /login，在工作台里用不了 */
function explainClaudeError(text: string): string {
  return /please run \/login/i.test(text)
    ? "Claude Code 没有登录，或登录已过期。请在终端运行 claude auth login，登录后重新发送。"
    : text;
}

/**
 * Claude Code CLI 适配器：
 * 负责拉起 `claude -p --output-format stream-json` 子进程，
 * 把它的事件流归一化成工作台统一的回调事件。
 */
export function spawnClaudeTurn(options: AgentRunOptions): AgentRunHandle {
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

  return spawnAgentProcess({
    bin: process.env.T3_CLONE_CLAUDE_BIN || "claude",
    args,
    cwd: options.cwd,
    onEvent: (event) => handleRawClaudeEvent(event, options),
    onStderr: options.onStderr,
  });
}

function handleRawClaudeEvent(
  raw: Record<string, unknown>,
  options: AgentRunOptions,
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
    const isError = Boolean(raw.is_error) || String(raw.subtype).startsWith("error");
    const text = typeof raw.result === "string" ? raw.result : undefined;
    options.onResult?.({
      resultText: text && isError ? explainClaudeError(text) : text,
      durationMs:
        typeof raw.duration_ms === "number" ? raw.duration_ms : undefined,
      costUsd:
        typeof raw.total_cost_usd === "number" ? raw.total_cost_usd : undefined,
      isError,
      sessionId:
        typeof raw.session_id === "string" ? raw.session_id : undefined,
    });
  }
}
