/**
 * 共享领域模型与前后端通信协议
 *
 * M2 升级：从 M1 的纯内存项目列表，扩展为完整的
 * Project -> Thread -> Message 三层领域模型与事件协议。
 */

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  createdAt: string;
}

export type ThreadStatus = "idle" | "running" | "error";

export interface ThreadSummary {
  id: string;
  projectId: string;
  title: string;
  status: ThreadStatus;
  branch: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MessageRole = "user" | "assistant" | "system";

export interface ThreadMessage {
  id: string;
  threadId: string;
  role: MessageRole;
  content: string;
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
  | { type: "message.send"; threadId: string; content: string };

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
