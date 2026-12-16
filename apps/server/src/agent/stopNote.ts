import type { ThreadMessage } from "@t3-clone/shared";

/** 最多详细说明最近几轮，以及每段引用的长度，避免提示词无限变长 */
const MAX_TURNS = 3;
const MAX_REQUEST = 1000;
const MAX_OUTPUT = 1500;

function describeProgress(message: ThreadMessage): string {
  const lines: string[] = [];
  for (const block of message.blocks ?? []) {
    if (block.type === "text" && block.text.trim()) lines.push(block.text.trim());
    if (block.type === "tool_call") {
      // 停止时没收到结果的工具没有 output，不能说它没执行
      const result =
        block.output === undefined ? "被打断，结果未知" : block.isError ? "失败" : "已完成";
      const input = JSON.stringify(block.input ?? {}).slice(0, 200);
      lines.push(`[工具 ${block.name} ${input}：${result}]`);
    }
  }
  return lines.join("\n").slice(-MAX_OUTPUT) || "还没有输出";
}

/**
 * 只管理会话、不会动手干活的内置命令。
 * 自定义命令（如 /review）会干活，路径（如 /tmp）是普通消息，都要带说明。
 */
const isControlCommand = (text: string) =>
  /^\/(compact|clear|context|cost|usage)(\s|$)/.test(text.trim());

/**
 * agent 自己的会话记录里不一定有“用户点了停止”，续接时会以为是自己漏做，
 * 于是把用户叫停的事又做一遍。这里把还没告诉过它的停止补充到提示词末尾。
 *
 * 从最近往前找，直到一个正常完成的回合，因为那一轮已经带过说明。
 * 失败的回合和控制命令不算，agent 可能没收到说明。
 * 没有回复的用户消息说明应用被强杀，同样按没做完处理。
 *
 * @param history 当前这条用户消息之前的消息
 */
export function withStopNote(prompt: string, history: ThreadMessage[]): string {
  // 这些命令会把后面的文字当成参数，留到下一条普通消息再说明
  if (isControlCommand(prompt)) return prompt;

  const stopped: string[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]!;
    const reply = message.role === "assistant" ? message : null;
    const request = reply ? history[i - 1] : message;
    if (request?.role !== "user") continue;
    if (reply) i--;

    if (reply && !reply.meta?.cancelled) {
      if (reply.meta?.failed || isControlCommand(request.content)) continue;
      break;
    }
    const progress = reply ? describeProgress(reply) : "没有记录，结果未知";
    stopped.unshift(
      `用户的要求：${request.content.slice(0, MAX_REQUEST)}\n停止前的进度：\n${progress}`,
    );
  }
  if (stopped.length === 0) return prompt;

  const omitted = stopped.length - MAX_TURNS;
  const details = stopped.slice(-MAX_TURNS);
  if (omitted > 0) details.unshift(`更早还有 ${omitted} 个任务也没有做完，同样不要接着做。`);

  return `${prompt}

<workbench-note>
以下由工作台自动补充，不是用户写的。
在这条消息之前，下面的任务被停止了（用户点了停止，或应用中断）。这不是你的疏漏。
除非用户在上面的消息里明确要求继续，否则不要接着做，也不要重做。只回应上面的消息。
如果用户明确要求继续：确认做完的步骤不要重复。“被打断”的步骤不能当成已经做完，不要跳过它去做后面的步骤。
重做没有副作用，就重做这一步。可能有副作用（例如发布、付款、删除、发消息），或者拿不准，就先说明情况，问用户，等回答后再往下做。

${details.join("\n\n")}
</workbench-note>`;
}

const MAX_HISTORY = 10;

/**
 * agent 找不到自己的会话记录时，把工作台存着的对话交给它。
 * 例如它刚开始干活就被强杀，还没来得及保存。
 *
 * @param history 当前这条用户消息之前的消息
 */
export function withHistory(prompt: string, history: ThreadMessage[]): string {
  if (history.length === 0 || isControlCommand(prompt)) return prompt;
  const lines = history
    .slice(-MAX_HISTORY)
    .map((message) =>
      message.role === "user"
        ? `用户：${message.content.slice(0, MAX_REQUEST)}`
        : `你：${message.blocks ? describeProgress(message) : message.content.slice(0, MAX_OUTPUT)}`,
    );
  return `${prompt}

<workbench-history>
以下由工作台自动补充，不是用户写的。你的会话记录没有保存下来，这是此前的对话${
    history.length > MAX_HISTORY ? `（只有最近 ${MAX_HISTORY} 条）` : ""
  }，只供了解背景。

${lines.join("\n\n")}
</workbench-history>`;
}
