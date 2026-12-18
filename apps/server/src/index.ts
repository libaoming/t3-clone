import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  AGENT_PROVIDERS,
  PERMISSION_MODES,
  type ClientMessage,
  type ServerHealth,
  type ServerMessage,
} from "@t3-clone/shared";
import { AgentRunner } from "./agent/runner";
import { Store } from "./db";

const PORT = Number(process.env.T3_CLONE_PORT ?? 4310);
const HOST = process.env.T3_CLONE_HOST ?? "127.0.0.1";
const SERVER_VERSION = "0.3.0-m3";
const startedAt = Date.now();
let shuttingDown = false;

/**
 * 允许访问本服务的网页来源。
 * 浏览器不会阻止任意网页连接 127.0.0.1 的 WebSocket，必须由服务端校验 Origin，
 * 否则用户打开的任何网站都能驱动本机 Agent 执行命令。
 */
const ALLOWED_ORIGINS = new Set(
  (process.env.T3_CLONE_ALLOWED_ORIGINS ?? "http://127.0.0.1:5173,http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

/** 校验 Host，防止恶意域名重绑定到 127.0.0.1 后冒充同源 */
const ALLOWED_HOSTS = new Set(
  ["127.0.0.1", "localhost", HOST].map((host) => `${host}:${PORT}`),
);

/** 跨域请求和 WebSocket 握手一定带 Origin；不带的是本机程序或同源请求，由 Host 校验兜底 */
function isAllowedOrigin(origin: string | undefined): boolean {
  return origin === undefined || ALLOWED_ORIGINS.has(origin);
}

const store = new Store();

function sendJson(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  body: unknown,
) {
  const { origin } = req.headers;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    Vary: "Origin",
    ...(origin && isAllowedOrigin(origin)
      ? { "Access-Control-Allow-Origin": origin }
      : {}),
  });
  res.end(JSON.stringify(body));
}

function sendWs(ws: WebSocket, message: ServerMessage) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function isAllowedHost(host: string | undefined): boolean {
  return host !== undefined && ALLOWED_HOSTS.has(host);
}

const server = http.createServer((req, res) => {
  if (!isAllowedHost(req.headers.host)) {
    sendJson(req, res, 403, { error: "Forbidden host" });
    return;
  }

  if (req.method === "GET" && req.url === "/api/health") {
    const health: ServerHealth = {
      ok: true,
      version: SERVER_VERSION,
      uptimeMs: Date.now() - startedAt,
      cwd: process.cwd(),
      dbPath: store.dbPath,
      projectCount: store.listProjects().length,
      threadCount: store.listThreads().length,
      activeRuns: runner.activeCount,
      connectedClients: wss.clients.size,
    };
    sendJson(req, res, 200, health);
    return;
  }

  sendJson(req, res, 404, { error: "Not found" });
});

const wss = new WebSocketServer({
  server,
  path: "/ws",
  verifyClient: ({ req }: { req: http.IncomingMessage }) => {
    const { host, origin } = req.headers;
    const allowed = isAllowedHost(host) && isAllowedOrigin(origin);
    if (!allowed) {
      console.warn(`[server] 拒绝连接: origin=${origin} host=${host}`);
    }
    return allowed;
  },
});

function broadcast(message: ServerMessage) {
  for (const client of wss.clients) {
    sendWs(client, message);
  }
}

const runner = new AgentRunner(store, broadcast);

wss.on("connection", (ws) => {
  console.log(`[server] client connected (total: ${wss.clients.size})`);

  sendWs(ws, {
    type: "welcome",
    serverVersion: SERVER_VERSION,
    connectedAt: new Date().toISOString(),
    dbPath: store.dbPath,
    projects: store.listProjects(),
    threads: store.listThreads(),
  });

  ws.on("message", (raw) => {
    if (shuttingDown) {
      sendWs(ws, { type: "error", message: "服务正在关闭" });
      return;
    }

    let command: ClientMessage;
    try {
      command = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      sendWs(ws, { type: "error", message: "无效的 JSON 消息" });
      return;
    }

    try {
      switch (command.type) {
        case "ping": {
          sendWs(ws, {
            type: "pong",
            sentAt: command.sentAt,
            serverTime: Date.now(),
          });
          break;
        }

        case "project.register": {
          const project = store.registerProject(command.path);
          broadcast({ type: "project.registered", project });
          break;
        }

        case "project.delete": {
          // 删除项目前先中止该项目下正在运行的 Agent 进程
          for (const thread of store.listThreadsByProject(command.projectId)) {
            runner.cancelTurn(thread.id);
          }
          const deleted = store.deleteProject(command.projectId);
          if (deleted) {
            broadcast({ type: "project.deleted", projectId: command.projectId });
          }
          break;
        }

        case "thread.create": {
          const thread = store.createThread(command.projectId, command.title);
          broadcast({ type: "thread.created", thread });
          break;
        }

        case "thread.setProvider": {
          if (!AGENT_PROVIDERS.includes(command.provider)) {
            throw new Error(`不支持的 agent: ${String(command.provider)}`);
          }
          const thread = store.setThreadProvider(command.threadId, command.provider);
          broadcast({ type: "thread.updated", thread });
          break;
        }

        case "thread.setPermissionMode": {
          // 正在跑的这一轮已经按原来的模式启动，改了界面会和实际不一致
          if (runner.isRunning(command.threadId)) {
            throw new Error("正在执行，等这一轮结束后再改权限模式");
          }
          const thread = store.setThreadPermissionMode(command.threadId, command.permissionMode);
          broadcast({ type: "thread.updated", thread });
          break;
        }

        case "thread.rename": {
          const thread = store.renameThread(command.threadId, command.title);
          broadcast({ type: "thread.updated", thread });
          break;
        }

        case "thread.delete": {
          runner.cancelTurn(command.threadId);
          const deleted = store.deleteThread(command.threadId);
          if (deleted) {
            broadcast({ type: "thread.deleted", threadId: command.threadId });
          }
          break;
        }

        case "thread.loadMessages": {
          const messages = store.listMessages(command.threadId);
          sendWs(ws, {
            type: "thread.messages",
            threadId: command.threadId,
            messages,
          });
          break;
        }

        case "message.send": {
          if (runner.isRunning(command.threadId)) {
            sendWs(ws, {
              type: "error",
              message: "当前线程正在运行中，请先等待完成或点击停止",
            });
            break;
          }
          // 不认识的模式先拒绝；消息存下来以后才存模式，消息没发出去模式也不变
          if (
            command.permissionMode !== undefined &&
            !PERMISSION_MODES.includes(command.permissionMode)
          ) {
            throw new Error(`不支持的权限模式: ${String(command.permissionMode)}`);
          }
          const appended = store.appendMessage(command.threadId, "user", command.content);
          const { message } = appended;
          const thread =
            command.permissionMode !== undefined
              ? store.setThreadPermissionMode(command.threadId, command.permissionMode)
              : appended.thread;
          broadcast({ type: "message.created", message, thread });

          // 启动这个对话选定的本机 agent
          runner.startTurn({
            threadId: command.threadId,
            prompt: message.content,
          });
          break;
        }

        case "turn.cancel": {
          runner.cancelTurn(command.threadId);
          break;
        }

        default: {
          sendWs(ws, { type: "error", message: "未知命令类型" });
        }
      }
    } catch (err) {
      sendWs(ws, {
        type: "error",
        message: err instanceof Error ? err.message : "命令执行失败",
      });
    }
  });

  ws.on("close", () => {
    console.log(`[server] client disconnected (total: ${wss.clients.size})`);
  });
});

/** 关停顺序：先等所有回合落盘，再关数据库 */
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  await runner.shutdown();
  for (const client of wss.clients) client.terminate();
  store.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

server.listen(PORT, HOST, () => {
  runner.killLeftovers();
  console.log(`[server] T3-clone local server listening on http://${HOST}:${PORT}`);
  console.log(`[server] WebSocket endpoint ready at ws://${HOST}:${PORT}/ws`);
  console.log(`[server] SQLite database: ${store.dbPath}`);
});
