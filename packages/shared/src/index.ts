/**
 * 共享领域模型与前后端通信协议
 *
 * 在真实的 T3 Code 架构中，前后端通过结构化的事件流（Event Stream）
 * 和命令（Command）进行通信。我们从 M1 就建立统一的强类型契约。
 */

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  addedAt: string;
}

export interface ServerHealth {
  ok: true;
  version: string;
  uptimeMs: number;
  cwd: string;
  connectedClients: number;
}

/** 前端 -> 后端发送的 WebSocket 命令 */
export type ClientMessage =
  | { type: "ping"; sentAt: number }
  | { type: "project.register"; path: string };

/** 后端 -> 前端推送的 WebSocket 事件 */
export type ServerMessage =
  | {
      type: "welcome";
      serverVersion: string;
      connectedAt: string;
      projects: ProjectSummary[];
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
