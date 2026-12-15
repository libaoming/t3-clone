import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import type { ClientMessage, ServerMessage } from "@t3-clone/shared";

const SERVER_ENTRY = path.join(import.meta.dir, "../src/index.ts");
const FAKE_CLAUDE = path.join(import.meta.dir, "fixtures/fake-claude.sh");
const WEB_ORIGIN = "http://127.0.0.1:5173";

const running: Bun.Subprocess[] = [];
const pidFiles: string[] = [];

afterEach(() => {
  for (const proc of running.splice(0)) proc.kill("SIGKILL");
  // 测试失败时也不残留假 claude 的进程
  for (const file of pidFiles.splice(0)) {
    for (const pid of readPids(file)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // 进程已退出
      }
    }
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

/** 从真实入口启动 server，使用临时数据库和假 claude */
async function startServer(mode = "hang", claudeBin = FAKE_CLAUDE) {
  const port = await freePort();
  const dir = mkdtempSync(path.join(os.tmpdir(), "t3-clone-test-"));
  const dbPath = path.join(dir, "data.db");
  const pidFile = path.join(dir, "pids.txt");
  pidFiles.push(pidFile);
  const proc = Bun.spawn([process.execPath, SERVER_ENTRY], {
    env: {
      ...process.env,
      T3_CLONE_PORT: String(port),
      T3_CLONE_DB_PATH: dbPath,
      T3_CLONE_CLAUDE_BIN: claudeBin,
      FAKE_CLAUDE_PIDS: pidFile,
      FAKE_CLAUDE_MODE: mode,
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  running.push(proc);

  const health = `http://127.0.0.1:${port}/api/health`;
  for (let i = 0; i < 100; i++) {
    const ready = await fetch(health).then((r) => r.ok, () => false);
    if (ready) return { proc, port, dir, dbPath, pidFile, health };
    await Bun.sleep(50);
  }
  throw new Error("server 未就绪");
}

function connect(port: number, origin?: string) {
  return new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    headers: origin ? { Origin: origin } : {},
  } as unknown as string[]);
}

function opens(ws: WebSocket): Promise<boolean> {
  return new Promise((resolve) => {
    ws.addEventListener("open", () => resolve(true));
    ws.addEventListener("error", () => resolve(false));
    ws.addEventListener("close", () => resolve(false));
  });
}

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

/** 走到回合进行中：假 claude 已输出文本，后代进程已启动 */
async function startRunningTurn(server: Awaited<ReturnType<typeof startServer>>) {
  const ws = connect(server.port, WEB_ORIGIN);
  const send = (message: ClientMessage) => ws.send(JSON.stringify(message));
  // 在发消息前就开始监听，避免回合结束得太快而漏收
  const ended = turnEnd(ws);
  const threadId = await new Promise<string>((resolve, reject) => {
    ws.addEventListener("error", () => reject(new Error("连接失败")));
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === "welcome") send({ type: "project.register", path: server.dir });
      if (message.type === "project.registered")
        send({ type: "thread.create", projectId: message.project.id });
      if (message.type === "thread.created")
        send({ type: "message.send", threadId: message.thread.id, content: "hi" });
      if (message.type === "turn.delta" || message.type === "turn.error") resolve(message.threadId);
      if (message.type === "error") reject(new Error(message.message));
    });
  });
  return { ws, send, threadId, ended, pids: readPids(server.pidFile) };
}

type TurnEnd = Extract<ServerMessage, { type: "turn.completed" | "turn.error" }>;

function turnEnd(ws: WebSocket): Promise<TurnEnd> {
  return new Promise((resolve) => {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === "turn.completed" || message.type === "turn.error") resolve(message);
    });
  });
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, Bun.sleep(ms).then(() => null)]);
}

function readPids(file: string): number[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").map(Number).filter((pid) => pid > 0);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilDead(pids: number[]) {
  for (let i = 0; i < 20 && pids.some(isAlive); i++) await Bun.sleep(50);
  return pids.filter(isAlive);
}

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
