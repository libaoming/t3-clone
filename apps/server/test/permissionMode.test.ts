import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ClientMessage, ServerMessage } from "@t3-clone/shared";
import {
  FAKE_CLAUDE,
  WEB_ORIGIN,
  cleanUp,
  connect,
  startRunningTurn,
  startServer,
  turnEnd,
  within,
} from "./helpers";

afterEach(cleanUp);

const startCodex = (extra = {}) => startServer("background", FAKE_CLAUDE, { codexMode: "ok", ...extra });

const codexArgs = (pidFile: string) =>
  readFileSync(`${pidFile}.codex-args`, "utf8").split("\0").slice(0, -1);

function nextMessage<T extends ServerMessage["type"]>(ws: WebSocket, type: T) {
  return new Promise<Extract<ServerMessage, { type: T }>>((resolve) => {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === type) resolve(message as Extract<ServerMessage, { type: T }>);
    });
  });
}

/** 关掉服务，用同一份数据再开一个 */
async function restart(server: Awaited<ReturnType<typeof startCodex>>) {
  server.proc.kill("SIGTERM");
  await server.proc.exited;
  const again = await startCodex({ dir: server.dir });
  const ws = connect(again.port, WEB_ORIGIN);
  const welcome = await nextMessage(ws, "welcome");
  const send = (message: ClientMessage) => ws.send(JSON.stringify(message));
  return { again, ws, send, welcome };
}

describe("每个对话记住自己的权限模式", () => {
  test("新对话默认 Edit", async () => {
    const server = await startCodex();
    const { ended } = await startRunningTurn(server, "codex");
    const end = await within(ended, 3000);
    expect(end?.thread.permissionMode).toBe("acceptEdits");
  }, 15000);

  test("选了 Auto 还没发消息就重开：仍是 Auto，下一句按 Auto 跑", async () => {
    const server = await startCodex();
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    const updated = nextMessage(ws, "thread.updated");
    send({ type: "thread.setPermissionMode", threadId, permissionMode: "auto" });
    expect((await within(updated, 1000))?.thread.permissionMode).toBe("auto");

    const { send: send2, ws: ws2, welcome } = await restart(server);
    expect(welcome.threads[0]?.permissionMode).toBe("auto");
    const next = turnEnd(ws2);
    // 不带 permissionMode，用对话里存的
    send2({ type: "message.send", threadId, content: "again" });
    expect((await within(next, 3000))?.type).toBe("turn.completed");
    expect(codexArgs(server.pidFile).at(-1)).toContain("--approve-for-me");
  }, 20000);

  test("发消息时带的模式也记下来", async () => {
    const server = await startCodex();
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    const next = turnEnd(ws);
    send({ type: "message.send", threadId, content: "look", permissionMode: "plan" });
    expect((await within(next, 3000))?.thread.permissionMode).toBe("plan");

    const { welcome } = await restart(server);
    expect(welcome.threads[0]?.permissionMode).toBe("plan");
  }, 20000);

  test("不认识的模式被拒绝，原来的不变", async () => {
    const server = await startCodex();
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    for (const bad of [
      { type: "thread.setPermissionMode", threadId, permissionMode: "bypassPermissions" },
      { type: "message.send", threadId, content: "x", permissionMode: "bypassPermissions" },
    ]) {
      const error = nextMessage(ws, "error");
      send(bad as ClientMessage);
      expect((await within(error, 1000))?.message).toBeTruthy();
    }
    const db = new Database(server.dbPath);
    expect(db.query("SELECT permission_mode FROM threads").get()).toEqual({
      permission_mode: "acceptEdits",
    });
    db.close();
    // 被拒绝的那句没有启动 agent
    expect(codexArgs(server.pidFile)).toHaveLength(1);
  }, 15000);

  test("回合进行中不能改模式：显示的和正在跑的一致", async () => {
    const server = await startServer("hang", FAKE_CLAUDE, { codexMode: "ok" });
    const { ws, send, threadId } = await startRunningTurn(server);
    const error = nextMessage(ws, "error");
    send({ type: "thread.setPermissionMode", threadId, permissionMode: "auto" });
    expect((await within(error, 1000))?.message).toBeTruthy();
    const db = new Database(server.dbPath);
    expect(db.query("SELECT permission_mode FROM threads").get()).toEqual({
      permission_mode: "acceptEdits",
    });
    db.close();
  }, 15000);

  test("消息没发出去，带的模式也不存", async () => {
    const server = await startCodex();
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    const error = nextMessage(ws, "error");
    send({ type: "message.send", threadId, content: "   ", permissionMode: "auto" });
    expect((await within(error, 1000))?.message).toBeTruthy();
    const db = new Database(server.dbPath);
    expect(db.query("SELECT permission_mode FROM threads").get()).toEqual({
      permission_mode: "acceptEdits",
    });
    db.close();
  }, 15000);

  test("升级前的旧对话按 Edit 处理", async () => {
    const server = await startCodex();
    const { ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    server.proc.kill("SIGTERM");
    await server.proc.exited;
    const db = new Database(server.dbPath);
    db.exec("ALTER TABLE threads DROP COLUMN permission_mode");
    db.close();

    const again = await startCodex({ dir: server.dir });
    const ws = connect(again.port, WEB_ORIGIN);
    const welcome = await nextMessage(ws, "welcome");
    expect(welcome.threads[0]?.permissionMode).toBe("acceptEdits");
  }, 15000);
});
