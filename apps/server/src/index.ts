import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type {
  ClientMessage,
  ServerHealth,
  ServerMessage,
} from "@t3-clone/shared";
import { Store } from "./db";

const PORT = Number(process.env.T3_CLONE_PORT ?? 4310);
const HOST = process.env.T3_CLONE_HOST ?? "127.0.0.1";
const SERVER_VERSION = "0.2.0-m2";
const startedAt = Date.now();

const store = new Store();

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
      dbPath: store.dbPath,
      projectCount: store.listProjects().length,
      threadCount: store.listThreads().length,
      connectedClients: wss.clients.size,
    };
    sendJson(res, 200, health);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

const wss = new WebSocketServer({ server, path: "/ws" });

function broadcast(message: ServerMessage) {
  for (const client of wss.clients) {
    sendWs(client, message);
  }
}

wss.on("connection", (ws) => {
  console.log(`[server] client connected (total: ${wss.clients.size})`);

  // 连接建立时下发 SQLite 中的项目和线程快照
  sendWs(ws, {
    type: "welcome",
    serverVersion: SERVER_VERSION,
    connectedAt: new Date().toISOString(),
    dbPath: store.dbPath,
    projects: store.listProjects(),
    threads: store.listThreads(),
  });

  ws.on("message", (raw) => {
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

        case "thread.rename": {
          const thread = store.renameThread(command.threadId, command.title);
          broadcast({ type: "thread.updated", thread });
          break;
        }

        case "thread.delete": {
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
          const { message, thread } = store.appendMessage(
            command.threadId,
            "user",
            command.content,
          );
          broadcast({ type: "message.created", message, thread });
          // M3 预告：这里将会触发 ClaudeAdapter，把流式输出实时推送回前端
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

function shutdown() {
  store.close();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(PORT, HOST, () => {
  console.log(`[server] T3-clone local server listening on http://${HOST}:${PORT}`);
  console.log(`[server] WebSocket endpoint ready at ws://${HOST}:${PORT}/ws`);
  console.log(`[server] SQLite database: ${store.dbPath}`);
});
