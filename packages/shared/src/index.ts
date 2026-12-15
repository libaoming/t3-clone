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

export type PermissionMode = "plan" | "acceptEdits" | "auto";

export interface ThreadSummary {
  id: string;
  projectId: string;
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
  model?: string;
  durationMs?: number;
  costUsd?: number;
  cancelled?: boolean;
  /** 回合异常失败，claude 可能没有记下这一轮 */
  failed?: boolean;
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
  | { type: "thread.rename"; threadId: string; title: string }
  | { type: "thread.delete"; threadId: string }
  | { type: "thread.loadMessages"; threadId: string }
  | {
      type: "message.send";
      threadId: string;
      content: string;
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
