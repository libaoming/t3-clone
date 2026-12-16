import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import type { AgentProvider, ClientMessage, ServerMessage } from "@t3-clone/shared";

export const SERVER_ENTRY = path.join(import.meta.dir, "../src/index.ts");
export const FAKE_CLAUDE = path.join(import.meta.dir, "fixtures/fake-claude.sh");
export const FAKE_CODEX = path.join(import.meta.dir, "fixtures/fake-codex.sh");
export const WEB_ORIGIN = "http://127.0.0.1:5173";

const running: Bun.Subprocess[] = [];
const pidFiles: string[] = [];

/** 每个测试文件都要自己登记 afterEach(cleanUp)，写在这里只对第一个文件生效 */
export function cleanUp() {
  for (const proc of running.splice(0)) proc.kill("SIGKILL");
  // 测试失败时也不残留假 agent 的进程
  for (const file of pidFiles.splice(0)) {
    for (const pid of readPids(file)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // 进程已退出
      }
    }
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

/** 从真实入口启动 server，使用临时数据库和假 agent。传 dir 可以模拟重启同一个应用 */
export async function startServer(
  mode = "hang",
  claudeBin = FAKE_CLAUDE,
  options: { codexMode?: string; codexBin?: string; codexModel?: string; dir?: string } = {},
) {
  const port = await freePort();
  const dir = options.dir ?? mkdtempSync(path.join(os.tmpdir(), "t3-clone-test-"));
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
      T3_CLONE_CODEX_BIN: options.codexBin ?? FAKE_CODEX,
      T3_CLONE_CODEX_MODEL: options.codexModel ?? "",
      FAKE_CODEX_MODE: options.codexMode ?? "ok",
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

export function connect(port: number, origin?: string) {
  return new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    headers: origin ? { Origin: origin } : {},
  } as unknown as string[]);
}

export function opens(ws: WebSocket): Promise<boolean> {
  return new Promise((resolve) => {
    ws.addEventListener("open", () => resolve(true));
    ws.addEventListener("error", () => resolve(false));
    ws.addEventListener("close", () => resolve(false));
  });
}

/** 走到回合进行中：假 agent 已输出文本，后代进程已启动 */
export async function startRunningTurn(
  server: Awaited<ReturnType<typeof startServer>>,
  provider: AgentProvider = "claude",
) {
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
      if (message.type === "thread.created") {
        if (provider !== "claude")
          send({ type: "thread.setProvider", threadId: message.thread.id, provider });
        send({ type: "message.send", threadId: message.thread.id, content: "hi" });
      }
      if (message.type === "turn.delta" || message.type === "turn.error") resolve(message.threadId);
      if (message.type === "error") reject(new Error(message.message));
    });
  });
  return { ws, send, threadId, ended, pids: readPids(server.pidFile) };
}

export type TurnEnd = Extract<ServerMessage, { type: "turn.completed" | "turn.error" }>;

export function turnEnd(ws: WebSocket): Promise<TurnEnd> {
  return new Promise((resolve) => {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === "turn.completed" || message.type === "turn.error") resolve(message);
    });
  });
}

export function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, Bun.sleep(ms).then(() => null)]);
}

export function readPids(file: string): number[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").map(Number).filter((pid) => pid > 0);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitUntilDead(pids: number[]) {
  for (let i = 0; i < 20 && pids.some(isAlive); i++) await Bun.sleep(50);
  return pids.filter(isAlive);
}

