import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type {
  ClientMessage,
  ProjectSummary,
  ServerHealth,
  ServerMessage,
} from "@t3-clone/shared";

const PORT = Number(process.env.T3_CLONE_PORT ?? 4310);
const HOST = process.env.T3_CLONE_HOST ?? "127.0.0.1";
const SERVER_VERSION = "0.1.0-m1";
const startedAt = Date.now();

/**
 * M1 先用内存数组暂存项目列表，方便聚焦前后端通信与桌面壳；
 * M2 我们会把它替换为 SQLite 持久化存储。
 */
const projects: ProjectSummary[] = [];

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(body));
}

function sendWs(ws: WebSocket, message: ServerMessage) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/health") {
    const health: ServerHealth = {
      ok: true,
      version: SERVER_VERSION,
      uptimeMs: Date.now() - startedAt,
      cwd: process.cwd(),
      connectedClients: wss.clients.size,
    };
    sendJson(res, 200, health);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

/**
 * WebSocket 服务挂载在同一个 HTTP Server 上（路径 /ws）。
 * 这样 HTTP REST 和实时事件流共享同一个本地端口，部署和桌面托管都很简洁。
 */
const wss = new WebSocketServer({ server, path: "/ws" });

function broadcast(message: ServerMessage) {
  for (const client of wss.clients) {
    sendWs(client, message);
  }
}

function registerProject(rawPath: string): ProjectSummary {
  const resolved = path.resolve(rawPath.trim());
  let stats;
  try {
    stats = statSync(resolved);
  } catch {
    throw new Error(`目录不存在: ${resolved}`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`目标不是文件夹: ${resolved}`);
  }

  const existing = projects.find((item) => item.path === resolved);
  if (existing) {
    return existing;
  }

  const project: ProjectSummary = {
    id: randomUUID(),
    name: path.basename(resolved) || resolved,
    path: resolved,
    addedAt: new Date().toISOString(),
  };
  projects.unshift(project);
  return project;
}

wss.on("connection", (ws) => {
  console.log(`[server] client connected (total: ${wss.clients.size})`);

  // 刚连上时，服务端主动下发一份欢迎信息 + 当前状态快照
  sendWs(ws, {
    type: "welcome",
    serverVersion: SERVER_VERSION,
    connectedAt: new Date().toISOString(),
    projects,
  });

  ws.on("message", (raw) => {
    let command: ClientMessage;
    try {
      command = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      sendWs(ws, { type: "error", message: "无效的 JSON 消息" });
      return;
    }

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
        try {
          const project = registerProject(command.path);
          // 广播给所有已连接窗口，实现多端/多窗口状态同步
          broadcast({ type: "project.registered", project });
        } catch (err) {
          sendWs(ws, {
            type: "error",
            message: err instanceof Error ? err.message : "注册项目失败",
          });
        }
        break;
      }

      default: {
        sendWs(ws, { type: "error", message: "未知命令类型" });
      }
    }
  });

  ws.on("close", () => {
    console.log(`[server] client disconnected (total: ${wss.clients.size})`);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[server] T3-clone local server listening on http://${HOST}:${PORT}`);
  console.log(`[server] WebSocket endpoint ready at ws://${HOST}:${PORT}/ws`);
});
