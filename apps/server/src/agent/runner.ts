import { randomUUID } from "node:crypto";
import type {
  MessageBlock,
  MessageMeta,
  PermissionMode,
  ServerMessage,
  ToolCallBlock,
} from "@t3-clone/shared";
import type { Store } from "../db";
import { spawnClaudeTurn, type ClaudeRunHandle } from "./claudeAdapter";
import { withStopNote } from "./stopNote";

interface ActiveRun {
  threadId: string;
  messageId: string;
  handle: ClaudeRunHandle;
  /** 回合收尾（含写入 SQLite）完成后 resolve */
  settled: Promise<void>;
  cancelled: boolean;
  blocks: MessageBlock[];
  sessionId?: string;
  model?: string;
  durationMs?: number;
  costUsd?: number;
  resultText?: string;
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
    run.cancelled = true;
    run.handle.cancel();
    return true;
  }

  /** 中止所有回合，并等待它们把已有输出写入数据库 */
  async shutdown(): Promise<void> {
    this.stopping = true;
    const runs = [...this.activeRuns.values()];
    for (const run of runs) {
      run.cancelled = true;
      run.handle.cancel();
    }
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
      cancelled: false,
      blocks: [],
      sessionId: thread.sessionId ?? undefined,
      model: thread.model ?? undefined,
      resultIsError: false,
      stderr: "",
    };

    const appendTextBlock = (kind: "thinking" | "text", delta: string) => {
      if (!delta) return;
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

    const handle = spawnClaudeTurn({
      cwd: project.path,
      // 最后一条是刚写入的当前消息
      prompt: withStopNote(prompt, this.store.listMessages(threadId).slice(0, -1)),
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
        if (summary.sessionId) run.sessionId = summary.sessionId;
        run.durationMs = summary.durationMs;
        run.costUsd = summary.costUsd;
        run.resultText = summary.resultText;
        run.resultIsError = summary.isError;
      },
      onStderr: (chunk) => {
        run.stderr = (run.stderr + chunk).slice(-4000);
      },
    });

    run.handle = handle;
    this.activeRuns.set(threadId, run);

    run.settled = handle.done
      .then(({ exitCode, signal }) => {
        this.activeRuns.delete(threadId);

        // 线程如果在执行期间已被用户删除，直接静默收尾
        if (!this.store.getThread(threadId)) return;

        // 把还没收到 tool_result 的工具块标为完成或中止
        for (const block of run.blocks) {
          if (block.type === "tool_call" && block.status === "running") {
            block.status = run.cancelled ? "error" : "done";
          }
        }

        const textFromBlocks = run.blocks
          .filter((b): b is { type: "text"; text: string } => b.type === "text")
          .map((b) => b.text)
          .join("\n\n")
          .trim();

        const finalContent =
          textFromBlocks ||
          run.resultText?.trim() ||
          (run.cancelled ? "（已手动停止生成）" : "");

        if (!textFromBlocks && run.resultText?.trim()) {
          run.blocks.push({ type: "text", text: run.resultText.trim() });
        }

        const meta: MessageMeta = {
          model: run.model,
          durationMs: run.durationMs,
          costUsd: run.costUsd,
          cancelled: run.cancelled || undefined,
        };

        const failed =
          !run.cancelled && (run.resultIsError || signal !== null || exitCode !== 0);

        if (failed) {
          const errorDetail =
            run.resultText?.trim() ||
            run.stderr.trim() ||
            `Claude CLI 异常退出（code=${exitCode}, signal=${signal}）`;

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
            { id: messageId, blocks: run.blocks, meta: { ...meta, failed: true } },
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

        const errorMsg =
          err instanceof Error
            ? `无法启动 Claude CLI：${err.message}`
            : "启动 Claude CLI 失败";

        const { message } = this.store.appendMessage(threadId, "assistant", errorMsg, {
          id: messageId,
          meta: { failed: true },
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
