import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ClientMessage, ServerMessage, ThreadMessage } from "@t3-clone/shared";
import {
  FAKE_CLAUDE,
  WEB_ORIGIN,
  cleanUp,
  connect,
  isAlive,
  opens,
  readPids,
  startRunningTurn,
  startServer,
  turnEnd,
  waitUntilDead,
  within,
} from "./helpers";

afterEach(cleanUp);

const startCodex = (codexMode: string, extra = {}) =>
  startServer("background", FAKE_CLAUDE, { codexMode, ...extra });

const readList = (file: string) => readFileSync(file, "utf8").split("\0").slice(0, -1);

function nextMessage<T extends ServerMessage["type"]>(ws: WebSocket, type: T) {
  return new Promise<Extract<ServerMessage, { type: T }>>((resolve) => {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === type) resolve(message as Extract<ServerMessage, { type: T }>);
    });
  });
}

/** 等后台命令真的启动，再去停止 */
async function waitForPids(file: string, count: number) {
  for (let i = 0; i < 40 && readPids(file).length < count; i++) await Bun.sleep(50);
  return readPids(file);
}

async function loadMessages(
  ws: WebSocket,
  send: (message: ClientMessage) => void,
  threadId: string,
): Promise<ThreadMessage[]> {
  const loaded = nextMessage(ws, "thread.messages");
  send({ type: "thread.loadMessages", threadId });
  return (await loaded).messages;
}

describe("接入 Codex", () => {
  test("文字、命令、改文件都能看到，并标明是 Codex 答的", async () => {
    const server = await startCodex("ok");
    const { ended } = await startRunningTurn(server, "codex");
    const end = await within(ended, 3000);
    expect(end?.type).toBe("turn.completed");
    expect(end?.thread.provider).toBe("codex");
    expect(end?.thread.sessionId).toBe("codex-session");
    expect(end?.message?.meta?.provider).toBe("codex");
    expect(end?.message?.blocks).toMatchObject([
      { type: "text", text: "first\n\nsecond" },
      { type: "tool_call", name: "Bash", input: { command: "date" }, output: "Wed Dec 16", status: "done" },
      { type: "tool_call", name: "Bash", input: { command: "ls /none" }, output: "No such file", status: "error" },
      { type: "tool_call", name: "Edit", input: { path: "hello.txt" }, status: "done" },
      { type: "text", text: "done" },
    ]);
    // 配置警告不是失败，也不该混进回复
    expect(JSON.stringify(end?.message)).not.toContain("harmless config warning");
  }, 15000);

  test("答完以后它迟迟不退出：几秒内显示完成，有意留在后台的命令不动", async () => {
    const server = await startCodex("linger");
    const { ended } = await startRunningTurn(server, "codex");
    const end = await within(ended, 5000);
    expect(end?.type).toBe("turn.completed");
    expect(end?.message?.content).toBe("all done");
    expect(end?.message?.meta?.cancelled).toBeUndefined();
    const [command, ...codex] = readPids(server.pidFile);
    expect(codex).toHaveLength(2);
    expect(await waitUntilDead(codex)).toEqual([]);
    expect(isAlive(command!)).toBe(true);
  }, 15000);

  test("第二句话续接同一个会话，权限模式对应到 Codex 的沙箱", async () => {
    const server = await startCodex("ok", { codexModel: "some-model" });
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    for (const permissionMode of ["plan", "auto"] as const) {
      const next = turnEnd(ws);
      send({ type: "message.send", threadId, content: "--again", permissionMode });
      expect((await within(next, 3000))?.type).toBe("turn.completed");
    }
    const [first, second, third] = readList(`${server.pidFile}.codex-args`);
    expect(first).toContain("--sandbox workspace-write");
    expect(first).toContain("--model some-model");
    expect(first).not.toContain("resume");
    expect(second).toContain("--sandbox read-only");
    expect(second).toEndWith("resume codex-session -");
    expect(third).toContain("--approve-for-me");
    expect(`${first}${second}${third}`).not.toContain("dangerously");
    // 提示词走标准输入，开头是横线也不会被当成参数
    expect(readList(`${server.pidFile}.prompts`)[1]).toBe("--again");
  }, 15000);

  test("点停止：Codex 和它单独启动的命令都停下，且告诉它不能接着做", async () => {
    const server = await startCodex("hang");
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    const pids = await waitForPids(server.pidFile, 2);
    expect(pids.filter(isAlive)).toHaveLength(2);
    send({ type: "turn.cancel", threadId });
    const end = await within(ended, 2500);
    expect(end?.type).toBe("turn.completed");
    expect(end?.message?.content).toBe("partial work");
    expect(end?.message?.meta).toMatchObject({ cancelled: true, cancelledBy: "user" });
    expect(await waitUntilDead(pids)).toEqual([]);

    const started = nextMessage(ws, "turn.delta");
    send({ type: "message.send", threadId, content: "刚才做到哪了" });
    await within(started, 3000);
    const prompt = readList(`${server.pidFile}.prompts`)[1];
    expect(prompt).toStartWith("刚才做到哪了");
    expect(prompt).toContain("不要接着做");
    expect(prompt).toContain("partial work");
  }, 15000);

  test("Codex 和命令都不理会停止信号时，仍然全部停下", async () => {
    const server = await startCodex("stubborn");
    const { send, threadId, ended } = await startRunningTurn(server, "codex");
    const pids = await waitForPids(server.pidFile, 3);
    expect(pids.filter(isAlive)).toHaveLength(3);
    send({ type: "turn.cancel", threadId });
    const end = await within(ended, 4500);
    expect(end?.message?.meta?.cancelledBy).toBe("user");
    // 停止以后冒出来的内容不算
    expect(end?.message?.content).toBe("partial work");
    const all = readPids(server.pidFile);
    expect(all).toHaveLength(4);
    expect(await waitUntilDead(all)).toEqual([]);
  }, 15000);

  for (const provider of ["codex", "claude"] as const) {
    test(`应用被强行杀掉再打开：${provider} 不会在背后接着干`, async () => {
      const server = await startServer("hang", FAKE_CLAUDE, { codexMode: "hang" });
      const { threadId } = await startRunningTurn(server, provider);
      const pids = await waitForPids(server.pidFile, 2);
      server.proc.kill("SIGKILL");
      await server.proc.exited;

      const again = await startServer("hang", FAKE_CLAUDE, { codexMode: "hang", dir: server.dir });
      expect(await waitUntilDead(pids)).toEqual([]);
      const ws = connect(again.port, WEB_ORIGIN);
      expect((await nextMessage(ws, "welcome")).threads[0]?.status).toBe("idle");
      // 只有用户的话，没有回复：界面据此显示“继续”
      const messages = await loadMessages(ws, (m) => ws.send(JSON.stringify(m)), threadId);
      expect(messages.map((m) => m.role)).toEqual(["user"]);
      expect(readList(`${server.pidFile}.prompts`)).toHaveLength(1);
    }, 15000);
  }

  for (const provider of ["codex", "claude"] as const) {
    test(`${provider} 自己没保存会话时，继续不报错，并把之前的对话告诉它`, async () => {
      const server = await startServer("hang", FAKE_CLAUDE, { codexMode: "hang" });
      const { threadId } = await startRunningTurn(server, provider);
      await waitForPids(server.pidFile, 2);
      server.proc.kill("SIGKILL");
      await server.proc.exited;

      const mode = "lost-session";
      const again = await startServer(mode, FAKE_CLAUDE, { codexMode: mode, dir: server.dir });
      const ws = connect(again.port, WEB_ORIGIN);
      await opens(ws);
      const ask = async (content: string) => {
        const next = turnEnd(ws);
        ws.send(JSON.stringify({ type: "message.send", threadId, content }));
        return within(next, 4000);
      };
      const prompts = () => readList(`${server.pidFile}.prompts`);

      const end = await ask("继续");
      expect(end?.type).toBe("turn.completed");
      expect(end?.message?.meta?.error).toBeUndefined();
      expect(end?.thread.sessionId).toEndWith("session-2");
      expect(prompts().at(-1)).toStartWith("继续");
      expect(prompts().at(-1)).toContain("此前的对话");
      expect(prompts().at(-1)).toContain("用户：hi");

      // 下一句正常续接新会话，不再重来，也不再附上对话
      const launches = prompts().length;
      expect((await ask("再问一句"))?.type).toBe("turn.completed");
      expect(prompts().slice(launches)).toEqual(["再问一句"]);
    }, 15000);
  }

  test("没拿到会话就失败：下一句仍会把之前的对话告诉它", async () => {
    const server = await startCodex("start-fail");
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    expect((await within(ended, 3000))?.type).toBe("turn.error");
    const next = turnEnd(ws);
    send({ type: "message.send", threadId, content: "再试一次" });
    await within(next, 3000);
    const args = readList(`${server.pidFile}.codex-args`);
    expect(args[1]).not.toContain("resume");
    expect(readList(`${server.pidFile}.prompts`)[1]).toContain("用户：hi");
  }, 15000);

  test("同一份数据开了第二个服务：不误杀第一个正在做的任务", async () => {
    const server = await startCodex("hang");
    await startRunningTurn(server, "codex");
    const pids = await waitForPids(server.pidFile, 2);
    await startCodex("hang", { dir: server.dir });
    await Bun.sleep(300);
    expect(pids.filter(isAlive)).toEqual(pids);
  }, 15000);

  test("关掉应用再打开：对话还在，标成应用中断，不自动接着做", async () => {
    const server = await startCodex("hang");
    const { threadId } = await startRunningTurn(server, "codex");
    const pids = await waitForPids(server.pidFile, 2);
    server.proc.kill("SIGTERM");
    await server.proc.exited;
    expect(await waitUntilDead(pids)).toEqual([]);

    const again = await startCodex("hang", { dir: server.dir });
    const ws = connect(again.port, WEB_ORIGIN);
    const welcome = nextMessage(ws, "welcome");
    await opens(ws);
    const thread = (await welcome).threads[0];
    expect(thread).toMatchObject({ id: threadId, provider: "codex", status: "idle", sessionId: "codex-session" });
    const messages = await loadMessages(ws, (m) => ws.send(JSON.stringify(m)), threadId);
    expect(messages).toHaveLength(2);
    expect(messages[1]?.content).toBe("partial work");
    expect(messages[1]?.meta).toMatchObject({ cancelled: true, cancelledBy: "app" });
    await Bun.sleep(500);
    expect(readList(`${server.pidFile}.prompts`)).toHaveLength(1);
  }, 15000);
});

describe("出错要写明原因和下一步", () => {
  for (const [name, mode, extra, words] of [
    ["没登录", "no-login", {}, ["没有登录", "codex login"]],
    ["没安装", "ok", { codexBin: "/nonexistent/codex" }, ["没有找到 Codex", "安装"]],
    ["模型不可用", "bad-model", {}, ["gpt-9.9-x", "config.toml"]],
    ["额度用完", "usage-limit", {}, ["额度", "usage limit"]],
    ["登录过期", "expired", {}, ["没有登录", "token expired"]],
    ["只报错、没有收尾事件", "exit-error", {}, ["额度", "usage limit"]],
    ["还没开始就失败", "start-fail", {}, ["重新发送", "something odd"]],
    ["没有收尾就退出", "truncated", {}, ["没有正常结束"]],
  ] as const) {
    test(name, async () => {
      const server = await startCodex(mode, extra);
      const { ended } = await startRunningTurn(server, "codex");
      const end = await within(ended, 3000);
      expect(end?.type).toBe("turn.error");
      expect(end?.thread.status).toBe("error");
      expect(end?.message?.meta?.failed).toBe(true);
      // 原因要存下来，重开后也看得到
      for (const word of words) expect(end?.message?.meta?.error).toContain(word);
      expect(await waitUntilDead(readPids(server.pidFile))).toEqual([]);
    }, 15000);
  }

  test("已经输出的内容和错误原因都保留，重新读取也在", async () => {
    const server = await startCodex("usage-limit");
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    const saved = (await loadMessages(ws, send, threadId))[1];
    expect(saved?.content).toBe("partial work");
    expect(saved?.meta?.error).toContain("额度");
  }, 15000);

  test("已经失败以后才点停止：仍然显示失败，不当成完成", async () => {
    const server = await startCodex("fail-linger");
    const { send, threadId, ended } = await startRunningTurn(server, "codex");
    await Bun.sleep(300);
    send({ type: "turn.cancel", threadId });
    const end = await within(ended, 3000);
    expect(end?.type).toBe("turn.error");
    expect(end?.message?.meta?.error).toContain("stream broke");
    expect(end?.message?.meta?.cancelled).toBeUndefined();
  }, 15000);

  test("回合失败时，没做完的命令不显示成完成", async () => {
    const server = await startCodex("cmd-fail");
    const { ended } = await startRunningTurn(server, "codex");
    const end = await within(ended, 3000);
    expect(end?.message?.blocks).toMatchObject([{ type: "tool_call", status: "error" }]);
  }, 15000);

  test("项目文件夹不在了：说文件夹的问题，不说没安装", async () => {
    const server = await startCodex("ok");
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    const db = new Database(server.dbPath);
    db.query("UPDATE projects SET path = '/nonexistent/project'").run();
    db.close();
    const next = turnEnd(ws);
    send({ type: "message.send", threadId, content: "hi" });
    const end = await within(next, 3000);
    expect(end?.type).toBe("turn.error");
    expect(end?.message?.meta?.error).toContain("文件夹不存在");
  }, 15000);
});

describe("一个对话固定一个 agent", () => {
  test("发出第一句话后不能换；不认识的 agent 也拒绝", async () => {
    const server = await startCodex("ok");
    const { ws, send, threadId, ended } = await startRunningTurn(server, "codex");
    await within(ended, 3000);
    for (const provider of ["claude", "whatever"]) {
      const error = nextMessage(ws, "error");
      send({ type: "thread.setProvider", threadId, provider } as ClientMessage);
      expect((await within(error, 1000))?.message).toBeTruthy();
    }
    const db = new Database(server.dbPath);
    expect(db.query("SELECT provider FROM threads").get()).toEqual({ provider: "codex" });
    db.close();
  }, 15000);

  test("升级前的旧对话仍由 Claude 回答", async () => {
    const server = await startCodex("ok");
    const { ended } = await startRunningTurn(server);
    expect((await within(ended, 3000))?.message?.meta?.provider).toBe("claude");
    server.proc.kill("SIGTERM");
    await server.proc.exited;
    const db = new Database(server.dbPath);
    db.exec("ALTER TABLE threads DROP COLUMN provider");
    db.close();

    const again = await startCodex("ok", { dir: server.dir });
    const ws = connect(again.port, WEB_ORIGIN);
    const welcome = await nextMessage(ws, "welcome");
    expect(welcome.threads[0]?.provider).toBe("claude");
    const next = turnEnd(ws);
    ws.send(JSON.stringify({ type: "message.send", threadId: welcome.threads[0]!.id, content: "hi" }));
    expect((await within(next, 3000))?.message?.meta?.provider).toBe("claude");
  }, 15000);
});
