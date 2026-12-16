import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ClientMessage, ServerMessage } from "@t3-clone/shared";
import {
  FAKE_CLAUDE,
  WEB_ORIGIN,
  cleanUp,
  connect,
  isAlive,
  opens,
  startRunningTurn,
  startServer,
  turnEnd,
  waitUntilDead,
  within,
} from "./helpers";

afterEach(cleanUp);

describe("来源校验", () => {
  test("拒绝外部网页的 WebSocket 连接", async () => {
    const { port } = await startServer();
    expect(await opens(connect(port, "https://evil.example"))).toBe(false);
    expect(await opens(connect(port, "null"))).toBe(false);
  });

  test("放行工作台前端和不带 Origin 的本机程序", async () => {
    const { port } = await startServer();
    expect(await opens(connect(port, WEB_ORIGIN))).toBe(true);
    expect(await opens(connect(port, "http://localhost:5173"))).toBe(true);
    expect(await opens(connect(port))).toBe(true);
  });

  test("拒绝伪造 Host 的请求（DNS rebinding）", async () => {
    const { port, health } = await startServer();
    const res = await fetch(health, { headers: { Host: `evil.example:${port}` } });
    expect(res.status).toBe(403);
  });

  test("health 接口不向外部网页开放跨域读取", async () => {
    const { health } = await startServer();
    const evil = await fetch(health, { headers: { Origin: "https://evil.example" } });
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    const web = await fetch(health, { headers: { Origin: WEB_ORIGIN } });
    expect(web.headers.get("access-control-allow-origin")).toBe(WEB_ORIGIN);
  });
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} 关停：保存已有输出，不留后代进程`, async () => {
    const server = await startServer();
    const { pids } = await startRunningTurn(server);
    expect(pids.filter(isAlive)).toHaveLength(3);

    const startedAt = Date.now();
    server.proc.kill(signal);
    const exitCode = await server.proc.exited;
    const elapsed = Date.now() - startedAt;
    const stderr = await new Response(server.proc.stderr as ReadableStream).text();

    const db = new Database(server.dbPath);
    const messages = db.query("SELECT role, content FROM messages ORDER BY rowid").all();
    const thread = db.query("SELECT status FROM threads").get();
    db.close();

    expect(messages).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "partial work" },
    ]);
    expect(thread).toEqual({ status: "idle" });
    expect(await waitUntilDead(pids)).toEqual([]);
    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(elapsed).toBeLessThan(2000);
  }, 15000);
}

for (const [mode, limit] of [["hang", 1500], ["stubborn", 3500]] as const) {
  test(`点停止（${mode}）：保存已有输出，不留后代进程`, async () => {
    const server = await startServer(mode);
    const { send, threadId, ended, pids } = await startRunningTurn(server);
    expect(pids.filter(isAlive)).toHaveLength(3);
    send({ type: "turn.cancel", threadId });

    const end = await within(ended, limit);
    expect(end?.type).toBe("turn.completed");
    expect(end?.message?.content).toBe("partial work");
    expect(end?.message?.meta?.cancelled).toBe(true);
    expect(end?.thread.status).toBe("idle");
    expect(await waitUntilDead(pids)).toEqual([]);
  }, 15000);
}

test("回合正常结束：不挂住，有意留下的后台进程继续运行", async () => {
  const server = await startServer("background");
  const { ended, pids } = await startRunningTurn(server);
  const end = await within(ended, 2000);
  expect(end?.type).toBe("turn.completed");
  // 后台进程在回合结束后还会写 stdout，管道若已关闭它就会写入失败而退出
  await Bun.sleep(1500);
  expect(pids).toHaveLength(1);
  expect(pids.filter(isAlive)).toEqual(pids);
}, 15000);

test("claude 被外部信号杀死时报错，并保留已有输出", async () => {
  const server = await startServer("crash");
  const { ended } = await startRunningTurn(server);
  const end = await within(ended, 2000);
  expect(end?.type).toBe("turn.error");
  expect(end?.thread.status).toBe("error");
  expect(end?.message?.content).toBe("partial work");
  expect(end?.message?.meta?.failed).toBe(true);
}, 15000);

test("claude 已退出但后代还在时点停止，仍会清理后代", async () => {
  const server = await startServer("crash-child");
  const { send, threadId, ended, pids } = await startRunningTurn(server);
  await Bun.sleep(100);
  send({ type: "turn.cancel", threadId });
  expect((await within(ended, 2000))?.message?.meta?.cancelled).toBe(true);
  expect(await waitUntilDead(pids)).toEqual([]);
}, 15000);

/** 假 claude 每轮实际收到的提示词 */
function readPrompts(pidFile: string): string[] {
  return readFileSync(`${pidFile}.prompts`, "utf8").split("\0").slice(0, -1);
}

/** 再发一条消息，等假 claude 收到后返回它拿到的提示词 */
async function sendAndReadPrompt(
  server: Awaited<ReturnType<typeof startServer>>,
  send: (message: ClientMessage) => void,
  threadId: string,
  content: string,
) {
  const before = readPrompts(server.pidFile).length;
  send({ type: "message.send", threadId, content });
  for (let i = 0; i < 40 && readPrompts(server.pidFile).length === before; i++) await Bun.sleep(50);
  return readPrompts(server.pidFile)[before];
}

describe("停止后再发消息", () => {
  test("告诉 claude 上一轮被停止、停在哪里，且不能自行接着做", async () => {
    const server = await startServer();
    const { send, threadId, ended } = await startRunningTurn(server);
    send({ type: "turn.cancel", threadId });
    await within(ended, 1500);

    const prompt = await sendAndReadPrompt(server, send, threadId, "刚才做到哪了");
    expect(prompt).toStartWith("刚才做到哪了");
    expect(prompt).toContain("被停止");
    expect(prompt).toContain("不要接着做");
    expect(prompt).toContain("用户的要求：hi");
    expect(prompt).toContain("partial work");
    // 界面和数据库只保留用户的原话
    const db = new Database(server.dbPath);
    const last = db.query("SELECT content FROM messages WHERE role='user' ORDER BY rowid DESC").get();
    db.close();
    expect(last).toEqual({ content: "刚才做到哪了" });
  }, 15000);

  test("连续停止两轮，两轮都要说明", async () => {
    const server = await startServer();
    const { ws, send, threadId, ended } = await startRunningTurn(server);
    send({ type: "turn.cancel", threadId });
    await within(ended, 1500);
    const secondEnded = turnEnd(ws);
    // 等第二轮真的输出了内容再停，否则停止前的进度不确定
    const secondDelta = new Promise<true>((resolve) => {
      ws.addEventListener("message", (event) => {
        if ((JSON.parse(String(event.data)) as ServerMessage).type === "turn.delta") resolve(true);
      });
    });
    await sendAndReadPrompt(server, send, threadId, "第二件事");
    expect(await within(secondDelta, 2000)).toBe(true);
    send({ type: "turn.cancel", threadId });
    expect((await within(secondEnded, 3500))?.message?.meta?.cancelled).toBe(true);

    const prompt = await sendAndReadPrompt(server, send, threadId, "现在呢");
    expect(prompt).toContain("用户的要求：hi");
    expect(prompt).toContain("用户的要求：第二件事");
    expect(prompt).toContain("partial work");
  }, 15000);

  test("上一轮正常结束时，原样发送用户的话", async () => {
    const server = await startServer("background");
    const { send, threadId, ended } = await startRunningTurn(server);
    await within(ended, 2000);
    expect(await sendAndReadPrompt(server, send, threadId, "下一件事")).toBe("下一件事");
  }, 15000);
});

for (const [name, mode, bin] of [
  ["没有输出就失败", "silent-fail", FAKE_CLAUDE],
  ["claude 启动不了", "hang", "/nonexistent/claude"],
] as const) {
  test(`${name}：留下失败记录，不当成用户停止`, async () => {
    const server = await startServer(mode, bin);
    const { ended } = await startRunningTurn(server);
    const end = await within(ended, 2000);
    expect(end?.type).toBe("turn.error");
    expect(end?.message?.content).toBeTruthy();
    expect(end?.message?.meta?.failed).toBe(true);
    expect(end?.message?.meta?.cancelled).toBeUndefined();
  }, 15000);
}
