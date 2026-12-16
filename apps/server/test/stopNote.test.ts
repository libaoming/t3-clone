import { expect, test } from "bun:test";
import type { MessageBlock, MessageMeta, ThreadMessage } from "@t3-clone/shared";
import { withStopNote } from "../src/agent/stopNote";

const user = (content: string): ThreadMessage => ({
  id: content, threadId: "t", role: "user", content, createdAt: "",
});
const reply = (meta: MessageMeta = {}, blocks: MessageBlock[] = []): ThreadMessage => ({
  id: "r", threadId: "t", role: "assistant", content: "回复", blocks, meta, createdAt: "",
});
const stopped = { cancelled: true };

test("停止已经说明过、且那一轮正常完成后，不再重复说明", () => {
  expect(withStopNote("新任务", [user("A"), reply(stopped), user("B"), reply()])).toBe("新任务");
});

test("说明过的那一轮失败了，要再说明一次", () => {
  const withReply = [user("A"), reply(stopped), user("B"), reply({ failed: true })];
  const withoutReply = [user("A"), reply(stopped), user("B")];
  expect(withStopNote("C", withReply)).toContain("用户的要求：A");
  expect(withStopNote("C", withoutReply)).toContain("用户的要求：A");
});

test("应用被强杀，没来得及保存回复，也按没做完处理", () => {
  expect(withStopNote("做到哪了", [user("A")])).toContain("用户的要求：A\n停止前的进度：\n没有记录，结果未知");
});

test("普通失败不当成用户停止", () => {
  expect(withStopNote("再试", [user("A"), reply({ failed: true })])).toBe("再试");
});

test("按发生顺序说明；超过三轮时，更早的也要提到", () => {
  const history = ["A", "B", "C", "D", "E"].flatMap((name) => [user(name), reply(stopped)]);
  const prompt = withStopNote("现在呢", history);
  expect(prompt).toContain("更早还有 2 个任务");
  expect(prompt).not.toContain("用户的要求：B");
  const order = ["C", "D", "E"].map((name) => prompt.indexOf(`用户的要求：${name}`));
  expect(order[0]).toBeGreaterThan(0);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("工具状态如实说明，被打断的不能说成已完成", () => {
  const tool = (name: string, extra: object): MessageBlock => ({
    type: "tool_call", id: name, name, input: {}, status: "error", ...extra,
  });
  const prompt = withStopNote("做到哪了", [
    user("A"),
    reply(stopped, [
      tool("Write", { output: "ok" }),
      tool("Read", { output: "没找到", isError: true }),
      tool("Bash", {}),
    ]),
  ]);
  expect(prompt).toContain("[工具 Write {}：已完成]");
  expect(prompt).toContain("[工具 Read {}：失败]");
  expect(prompt).toContain("[工具 Bash {}：被打断，结果未知]");
});

test("控制命令原样发送，停止说明留给下一条；会干活的命令和路径都带说明", () => {
  const history = [user("A"), reply(stopped)];
  expect(withStopNote("/compact", history)).toBe("/compact");
  expect(withStopNote("继续聊", [...history, user("/compact"), reply()])).toContain("用户的要求：A");
  for (const text of ["/review", "/tmp 里的日志看一下", "/Users/me/a.txt 看看"]) {
    expect(withStopNote(text, history)).toContain("用户的要求：A");
  }
});

test("用户要求继续时：被打断的步骤不算做完，不能跳过", () => {
  const prompt = withStopNote("继续", [user("先测试，再发布"), reply(stopped)]);
  expect(prompt).toContain("“被打断”的步骤不能当成已经做完");
  expect(prompt).toContain("不要跳过它去做后面的步骤");
  expect(prompt).toContain("先说明情况，问用户");
});
