/**
 * 共享领域模型与前后端通信协议
 *
 * M3 升级：引入统一的结构化消息块（thinking / text / tool_call）、
 * Claude 会话续接字段（sessionId / model）以及流式事件与中断命令。
 */

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  createdAt: string;
}

export type ThreadStatus = "idle" | "running" | "error";

/** 权限模式。每个对话各记一份，新对话默认 acceptEdits */
export const PERMISSION_MODES = ["plan", "acceptEdits", "auto"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export const DEFAULT_PERMISSION_MODE: PermissionMode = "acceptEdits";

/** 干活的 agent。一个对话发出第一句话后固定用一个 */
export const AGENT_PROVIDERS = ["claude", "codex"] as const;
export type AgentProvider = (typeof AGENT_PROVIDERS)[number];
export const AGENT_LABELS: Record<AgentProvider, string> = {
  claude: "Claude",
  codex: "Codex",
};

export interface ThreadSummary {
  id: string;
  projectId: string;
  provider: AgentProvider;
  /** 下一句话按这个模式跑。重开应用后保留 */
  permissionMode: PermissionMode;
  title: string;
  status: ThreadStatus;
  branch: string | null;
  sessionId: string | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MessageRole = "user" | "assistant" | "system";

export interface ToolCallBlock {
  type: "tool_call";
  id: string;
  name: string;
  input: unknown;
  output?: string;
  isError?: boolean;
  status: "running" | "done" | "error";
}

export type MessageBlock =
  | { type: "thinking"; text: string }
  | { type: "text"; text: string }
  | ToolCallBlock;

export interface MessageMeta {
  /** 这条回复是谁答的。接入 Codex 之前的旧消息没有，都是 claude */
  provider?: AgentProvider;
  model?: string;
  durationMs?: number;
  costUsd?: number;
  cancelled?: boolean;
  /** 谁让它停的：用户点了停止，或应用关闭。只有后者适合提供“继续” */
  cancelledBy?: "user" | "app";
  /** 回合异常失败，agent 可能没有记下这一轮 */
  failed?: boolean;
  /** 失败的原因和下一步，给人看 */
  error?: string;
}

export interface ThreadMessage {
  id: string;
  threadId: string;
  role: MessageRole;
  content: string;
  blocks?: MessageBlock[];
  meta?: MessageMeta;
  createdAt: string;
}

export interface ServerHealth {
  ok: true;
  version: string;
  uptimeMs: number;
  cwd: string;
  dbPath: string;
  projectCount: number;
  threadCount: number;
  activeRuns: number;
  connectedClients: number;
}

/** 前端 -> 后端发送的 WebSocket 命令 */
export type ClientMessage =
  | { type: "ping"; sentAt: number }
  | { type: "project.register"; path: string }
  | { type: "project.delete"; projectId: string }
  | { type: "thread.create"; projectId: string; title?: string }
  /** 只能在对话还没有消息时使用 */
  | { type: "thread.setProvider"; threadId: string; provider: AgentProvider }
  /** 随时可改，从下一句话起生效 */
  | { type: "thread.setPermissionMode"; threadId: string; permissionMode: PermissionMode }
  | { type: "thread.rename"; threadId: string; title: string }
  | { type: "thread.delete"; threadId: string }
  | { type: "thread.loadMessages"; threadId: string }
  | {
      type: "message.send";
      threadId: string;
      content: string;
      /** 带了就先存进对话；不带就用对话里存的 */
      permissionMode?: PermissionMode;
    }
  | { type: "turn.cancel"; threadId: string };

/** 后端 -> 前端推送的 WebSocket 事件 */
export type ServerMessage =
  | {
      type: "welcome";
      serverVersion: string;
      connectedAt: string;
      dbPath: string;
      projects: ProjectSummary[];
      threads: ThreadSummary[];
    }
  | {
      type: "pong";
      sentAt: number;
      serverTime: number;
    }
  | {
      type: "project.registered";
      project: ProjectSummary;
    }
  | {
      type: "project.deleted";
      projectId: string;
    }
  | {
      type: "thread.created";
      thread: ThreadSummary;
    }
  | {
      type: "thread.updated";
      thread: ThreadSummary;
    }
  | {
      type: "thread.deleted";
      threadId: string;
    }
  | {
      type: "thread.messages";
      threadId: string;
      messages: ThreadMessage[];
    }
  | {
      type: "message.created";
      message: ThreadMessage;
      thread: ThreadSummary;
    }
  | {
      type: "turn.started";
      threadId: string;
      messageId: string;
      thread: ThreadSummary;
    }
  | {
      type: "turn.delta";
      threadId: string;
      messageId: string;
      kind: "thinking" | "text";
      delta: string;
    }
  | {
      type: "turn.tool_start";
      threadId: string;
      messageId: string;
      toolCall: ToolCallBlock;
    }
  | {
      type: "turn.tool_result";
      threadId: string;
      messageId: string;
      toolUseId: string;
      output: string;
      isError: boolean;
    }
  | {
      type: "turn.completed";
      threadId: string;
      message: ThreadMessage;
      thread: ThreadSummary;
    }
  | {
      type: "turn.error";
      threadId: string;
      error: string;
      thread: ThreadSummary;
      message?: ThreadMessage;
    }
  | {
      type: "error";
      message: string;
    };

/**
 * Electron Preload 暴露给前端渲染进程的安全桥接接口。
 * 前端通过 `window.desktopBridge` 调用原生系统能力。
 */
export interface DesktopBridge {
  platform: string;
  selectDirectory: () => Promise<string | null>;
}
