import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  AGENT_LABELS,
  type AgentProvider,
  type MessageBlock,
  type MessageMeta,
  type PermissionMode,
  type ServerMessage,
  type ToolCallBlock,
} from "@t3-clone/shared";
import type { Store } from "../db";
import { spawnClaudeTurn } from "./claudeAdapter";
import { spawnCodexTurn } from "./codexAdapter";
import { killLeftoverAgent, processStartTime } from "./process";
import { withHistory, withStopNote } from "./stopNote";
import type { AgentRunHandle, AgentRunOptions } from "./types";

/** 加一个 agent：写一个适配器，登记在这里 */
const ADAPTERS: Record<AgentProvider, (options: AgentRunOptions) => AgentRunHandle> = {
  claude: spawnClaudeTurn,
  codex: spawnCodexTurn,
};

const INSTALL_HINTS: Record<AgentProvider, string> = {
  claude: "没有找到 Claude Code。请先安装：https://claude.com/claude-code",
  codex: "没有找到 Codex。请先安装：https://github.com/openai/codex",
};

/** 续接时 agent 说找不到会话，两家的原话 */
const SESSION_LOST = /no rollout found for thread id|No conversation found with session ID/i;

interface ActiveRun {
  threadId: string;
  messageId: string;
  handle: AgentRunHandle;
  /** 回合收尾（含写入 SQLite）完成后 resolve */
  settled: Promise<void>;
  cancelledBy?: "user" | "app";
  /** 有人要求停止。即使 agent 已报告结果也会记下，用来避免再启动它 */
  stopRequested: boolean;
  blocks: MessageBlock[];
  sessionId?: string;
  model?: string;
  durationMs?: number;
  costUsd?: number;
  resultText?: string;
  /** agent 已报告结果，之后再停止也不改变这一轮的成败 */
  hasResult: boolean;
  resultIsError: boolean;
  stderr: string;
}

/** 关停时等待回合收尾的上限，需大于适配器里 SIGTERM -> SIGKILL 的 2 秒 */
const SHUTDOWN_TIMEOUT_MS = 4000;

/**
 * AgentRunner：维护所有正在执行中的线程会话（Map<threadId, ActiveRun>）。
 * 负责驱动线程状态机（idle -> running -> idle/error）、聚合结构化消息块，
 * 并在回合结束或中止时持久化到 SQLite。
 */
export class AgentRunner {
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly ownerStartedAt = processStartTime(process.pid);
  private stopping = false;

  constructor(
    private readonly store: Store,
    private readonly broadcast: (message: ServerMessage) => void,
  ) {}

  get activeCount(): number {
    return this.activeRuns.size;
  }

  isRunning(threadId: string): boolean {
    return this.activeRuns.has(threadId);
  }

  cancelTurn(threadId: string): boolean {
    const run = this.activeRuns.get(threadId);
    if (!run) return false;
    this.stop(run, "user");
    return true;
  }

  private stop(run: ActiveRun, by: "user" | "app") {
    run.stopRequested = true;
    if (!run.hasResult) run.cancelledBy ??= by;
    run.handle.cancel();
  }

  /**
   * 应用上次被强行杀掉时，agent 可能还在背后干活。重开后要等人点“继续”，所以先结束它们。
   * 启动它们的服务还在运行时不动，那是另一个窗口正在做的任务。
   */
  killLeftovers() {
    for (const leftover of this.store.listAgentProcesses()) {
      if (processStartTime(leftover.ownerPid) === leftover.ownerStartedAt) continue;
      killLeftoverAgent(leftover.pid, leftover.startedAt);
      this.store.removeAgentProcess(leftover.pid);
    }
  }

  /** 中止所有回合，并等待它们把已有输出写入数据库 */
  async shutdown(): Promise<void> {
    this.stopping = true;
    const runs = [...this.activeRuns.values()];
    for (const run of runs) this.stop(run, "app");
    await Promise.race([
      Promise.all(runs.map((run) => run.settled)),
      new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
    ]);
  }

  startTurn(params: {
    threadId: string;
    prompt: string;
    permissionMode?: PermissionMode;
  }) {
    const { threadId, prompt } = params;
    const permissionMode: PermissionMode = params.permissionMode ?? "acceptEdits";

    if (this.stopping) {
      throw new Error("服务正在关闭，无法开始新的回合");
    }
    if (this.activeRuns.has(threadId)) {
      throw new Error("当前线程正在执行中，请等待完成或先点击停止");
    }

    const thread = this.store.getThread(threadId);
    if (!thread) {
      throw new Error(`线程不存在: ${threadId}`);
    }
    const project = this.store.getProject(thread.projectId);
    if (!project) {
      throw new Error(`所属项目不存在: ${thread.projectId}`);
    }

    const { provider } = thread;
    const label = AGENT_LABELS[provider];
    const messageId = randomUUID();
    const runningThread = this.store.updateThreadRuntime(threadId, {
      status: "running",
    });

    this.broadcast({
      type: "turn.started",
      threadId,
      messageId,
      thread: runningThread,
    });

    const run: ActiveRun = {
      threadId,
      messageId,
      handle: { cancel: () => {}, done: Promise.resolve({ exitCode: 0, signal: null }) },
      settled: Promise.resolve(),
      blocks: [],
      sessionId: thread.sessionId ?? undefined,
      model: thread.model ?? undefined,
      stopRequested: false,
      hasResult: false,
      resultIsError: false,
      stderr: "",
    };

    // 点停止以后，agent 收尾时冒出来的内容一律不要
    const appendTextBlock = (kind: "thinking" | "text", delta: string) => {
      if (!delta || run.cancelledBy) return;
      const last = run.blocks[run.blocks.length - 1];
      if (last && last.type === kind) {
        last.text += delta;
      } else {
        run.blocks.push({ type: kind, text: delta });
      }
      this.broadcast({
        type: "turn.delta",
        threadId,
        messageId,
        kind,
        delta,
      });
    };

    const upsertToolCall = (toolCall: ToolCallBlock) => {
      if (run.cancelledBy) return;
      const existing = run.blocks.find(
        (b): b is ToolCallBlock => b.type === "tool_call" && b.id === toolCall.id,
      );
      if (existing) {
        existing.name = toolCall.name;
        if (
          toolCall.input &&
          typeof toolCall.input === "object" &&
          Object.keys(toolCall.input as Record<string, unknown>).length > 0
        ) {
          existing.input = toolCall.input;
        }
        this.broadcast({
          type: "turn.tool_start",
          threadId,
          messageId,
          toolCall: { ...existing },
        });
      } else {
        run.blocks.push(toolCall);
        this.broadcast({
          type: "turn.tool_start",
          threadId,
          messageId,
          toolCall,
        });
      }
    };

    // 最后一条是刚写入的当前消息
    const history = this.store.listMessages(threadId).slice(0, -1);
    const notedPrompt = withStopNote(prompt, history);

    const agentOptions: AgentRunOptions = {
      cwd: project.path,
      // 上一次没拿到会话就失败时，也要让它知道之前聊过什么
      prompt: thread.sessionId ? notedPrompt : withHistory(notedPrompt, history),
      sessionId: thread.sessionId,
      permissionMode,
      onInit: ({ sessionId, model }) => {
        if (sessionId) run.sessionId = sessionId;
        if (model) run.model = model;
        if (this.store.getThread(threadId)) {
          const updated = this.store.updateThreadRuntime(threadId, {
            sessionId: run.sessionId ?? null,
            model: run.model ?? null,
          });
          this.broadcast({ type: "thread.updated", thread: updated });
        }
      },
      onThinkingDelta: (delta) => appendTextBlock("thinking", delta),
      onTextDelta: (delta) => appendTextBlock("text", delta),
      onToolStart: (toolCall) => upsertToolCall(toolCall),
      onToolResult: ({ toolUseId, output, isError }) => {
        if (run.cancelledBy) return;
        const target = run.blocks.find(
          (b): b is ToolCallBlock => b.type === "tool_call" && b.id === toolUseId,
        );
        if (target) {
          target.output = output;
          target.isError = isError;
          target.status = isError ? "error" : "done";
        }
        this.broadcast({
          type: "turn.tool_result",
          threadId,
          messageId,
          toolUseId,
          output,
          isError,
        });
      },
      onResult: (summary) => {
        // 停止过程中冒出来的报错是停止造成的，不算失败
        if (run.cancelledBy) return;
        run.hasResult = true;
        if (summary.sessionId) run.sessionId = summary.sessionId;
        run.durationMs = summary.durationMs;
        run.costUsd = summary.costUsd;
        run.resultText = summary.resultText;
        run.resultIsError = summary.isError;
      },
      onStderr: (chunk) => {
        run.stderr = (run.stderr + chunk).slice(-4000);
      },
    };

    const launch = async (options: AgentRunOptions) => {
      const handle = ADAPTERS[provider](options);
      run.handle = handle;
      const { pid } = handle;
      const startedAt = pid ? processStartTime(pid) : null;
      if (pid && startedAt && this.ownerStartedAt) {
        this.store.addAgentProcess({
          pid,
          startedAt,
          ownerPid: process.pid,
          ownerStartedAt: this.ownerStartedAt,
        });
      }
      const result = await handle.done;
      if (pid) this.store.removeAgentProcess(pid);
      return result;
    };

    this.activeRuns.set(threadId, run);
    run.settled = launch(agentOptions)
      .then((result) => {
        const sessionLost =
          thread.sessionId &&
          result.exitCode !== 0 &&
          run.blocks.length === 0 &&
          SESSION_LOST.test(run.stderr);
        if (!sessionLost || run.stopRequested || !this.store.getThread(threadId)) return result;

        // 换一个新会话重来，否则这个对话以后每句话都会失败
        run.sessionId = undefined;
        run.hasResult = false;
        run.resultIsError = false;
        run.resultText = undefined;
        run.stderr = "";
        return launch({
          ...agentOptions,
          sessionId: null,
          prompt: withHistory(notedPrompt, history),
        });
      })
      .then(({ exitCode, signal }) => {
        this.activeRuns.delete(threadId);

        // 线程如果在执行期间已被用户删除，直接静默收尾
        if (!this.store.getThread(threadId)) return;

        const failed = run.hasResult
          ? run.resultIsError
          : !run.cancelledBy && (signal !== null || exitCode !== 0);

        // 把还没收到 tool_result 的工具块标为完成或中止
        for (const block of run.blocks) {
          if (block.type === "tool_call" && block.status === "running") {
            block.status = run.cancelledBy || failed ? "error" : "done";
          }
        }

        // 失败时 resultText 是报错，单独存进 meta.error，不当成回复
        const resultText = failed ? "" : run.resultText?.trim();

        const textFromBlocks = run.blocks
          .filter((b): b is { type: "text"; text: string } => b.type === "text")
          .map((b) => b.text)
          .join("\n\n")
          .trim();

        const finalContent =
          textFromBlocks ||
          resultText ||
          (run.cancelledBy === "app" ? "（应用关闭，任务中断）" : run.cancelledBy ? "（已手动停止生成）" : "");

        if (!textFromBlocks && resultText) {
          run.blocks.push({ type: "text", text: resultText });
        }

        const meta: MessageMeta = {
          provider,
          model: run.model,
          durationMs: run.durationMs,
          costUsd: run.costUsd,
          cancelled: run.cancelledBy ? true : undefined,
          cancelledBy: run.cancelledBy,
        };

        if (failed) {
          const errorDetail =
            run.resultText?.trim() ||
            run.stderr.trim() ||
            `${label} 异常退出（code=${exitCode}, signal=${signal}）`;

          const erroredThread = this.store.updateThreadRuntime(threadId, {
            status: "error",
            sessionId: run.sessionId ?? null,
            model: run.model ?? null,
          });

          // 没有输出也要留下记录，否则这条用户消息会被当成“应用被强杀”
          const savedMsg = this.store.appendMessage(
            threadId,
            "assistant",
            finalContent || errorDetail,
            {
              id: messageId,
              blocks: run.blocks.length > 0 ? run.blocks : undefined,
              meta: { ...meta, failed: true, error: errorDetail },
            },
          ).message;

          this.broadcast({
            type: "turn.error",
            threadId,
            error: errorDetail,
            thread: erroredThread,
            message: savedMsg,
          });
          return;
        }

        // 正常完成或用户主动中断：保存消息并将线程恢复为 idle
        const { message } = this.store.appendMessage(
          threadId,
          "assistant",
          finalContent || "（无文本输出）",
          {
            id: messageId,
            blocks: run.blocks.length > 0 ? run.blocks : undefined,
            meta,
          },
        );

        const idleThread = this.store.updateThreadRuntime(threadId, {
          status: "idle",
          sessionId: run.sessionId ?? null,
          model: run.model ?? null,
        });

        this.broadcast({
          type: "turn.completed",
          threadId,
          message,
          thread: idleThread,
        });
      })
      .catch((err: unknown) => {
        this.activeRuns.delete(threadId);
        if (!this.store.getThread(threadId)) return;

        const detail = err instanceof Error ? err.message : String(err);
        const isMissing = (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
        // 工作目录不存在时系统报的也是 ENOENT
        const errorMsg = !existsSync(project.path)
          ? `项目文件夹不存在：${project.path}。请把它放回原处，或重新添加项目。`
          : isMissing
            ? INSTALL_HINTS[provider]
            : `无法启动 ${label}：${detail}`;

        const { message } = this.store.appendMessage(threadId, "assistant", errorMsg, {
          id: messageId,
          meta: { provider, failed: true, error: errorMsg },
        });
        const erroredThread = this.store.updateThreadRuntime(threadId, {
          status: "error",
        });

        this.broadcast({
          type: "turn.error",
          threadId,
          error: errorMsg,
          thread: erroredThread,
          message,
        });
      });
  }
}
