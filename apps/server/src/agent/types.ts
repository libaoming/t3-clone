import type { PermissionMode, ToolCallBlock } from "@t3-clone/shared";

/** 统一接口：每个 agent 的适配器都接收这些参数，并把自己的输出转成这些回调 */
export interface AgentRunOptions {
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

export interface AgentRunHandle {
  pid?: number;
  cancel: () => void;
  done: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>;
}
