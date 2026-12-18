import { useEffect, useRef, useState } from "react";
import {
  Bot,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  Send,
  Shield,
  Sparkles,
  Square,
  User,
} from "lucide-react";
import { AGENT_LABELS, AGENT_PROVIDERS } from "@t3-clone/shared";
import type {
  AgentProvider,
  MessageBlock,
  PermissionMode,
  ProjectSummary,
  ThreadMessage,
  ThreadSummary,
} from "@t3-clone/shared";
import { MessageBlocks } from "./MessageBlocks";

export interface StreamingTurnState {
  messageId: string;
  blocks: MessageBlock[];
}

interface ThreadViewProps {
  project: ProjectSummary | null;
  thread: ThreadSummary | null;
  messages: ThreadMessage[];
  streamingTurn: StreamingTurnState | null;
  isPendingSend: boolean;
  connected: boolean;
  onCreateThread: (projectId: string) => void;
  onSetProvider: (threadId: string, provider: AgentProvider) => void;
  onSetPermissionMode: (
    threadId: string,
    permissionMode: PermissionMode,
  ) => void;
  onSendMessage: (threadId: string, content: string) => void;
  onCancelTurn: (threadId: string) => void;
}

const RESUME_PROMPT =
  "继续刚才被中断的任务。先检查上一步做完没有，不要重复已经做完的事。";

const getPermissionOptions = (
  providerLabel: string,
): { value: PermissionMode; label: string; hint: string }[] => [
  { value: "plan", label: "Plan 只读", hint: "只读探索与方案规划，不改文件" },
  { value: "acceptEdits", label: "Edit 改代码", hint: "允许读写和编辑项目文件" },
  {
    value: "auto",
    label: "Auto 自动",
    hint: `${providerLabel} 自动决策工具权限`,
  },
];

export function ThreadView({
  project,
  thread,
  messages,
  streamingTurn,
  isPendingSend,
  connected,
  onCreateThread,
  onSetProvider,
  onSetPermissionMode,
  onSendMessage,
  onCancelTurn,
}: ThreadViewProps) {
  const [draft, setDraft] = useState("");
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const isRunning = thread?.status === "running" || Boolean(streamingTurn);
  const isBusy = isRunning || isPendingSend;

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingTurn?.blocks.length, thread?.id]);

  const handleSubmit = () => {
    if (!thread || !draft.trim() || !connected || isBusy) return;
    onSendMessage(thread.id, draft.trim());
    setDraft("");
  };

  if (!project) {
    return (
      <main className="flex min-w-0 flex-1 flex-col items-center justify-center bg-zinc-950 p-8 text-center">
        <div className="max-w-md space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/30">
            <Sparkles className="h-6 w-6" />
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            先添加一个本地项目开始
          </h2>
          <p className="text-xs leading-relaxed text-zinc-400">
            点击左上角「打开目录」选择一个本地代码仓库，新建线程后即可直接驱动本机
            Claude 或 Codex CLI 流式干活。
          </p>
        </div>
      </main>
    );
  }

  if (!thread) {
    return (
      <main className="flex min-w-0 flex-1 flex-col items-center justify-center bg-zinc-950 p-8 text-center">
        <div className="max-w-md space-y-4">
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-zinc-100">
              {project.name}
            </h2>
            <p className="font-mono text-xs text-zinc-500">{project.path}</p>
          </div>
          <p className="text-xs leading-relaxed text-zinc-400">
            每个线程独立绑定一个 Claude 或 Codex Session（支持自动续接多轮上下文）。
          </p>
          <button
            type="button"
            onClick={() => onCreateThread(project.id)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-indigo-400"
          >
            <MessageSquarePlus className="h-4 w-4" />
            新建对话线程
          </button>
        </div>
      </main>
    );
  }

  const providerLabel = AGENT_LABELS[thread.provider];
  const permissionOptions = getPermissionOptions(providerLabel);
  const lastMessage = messages[messages.length - 1];
  const canResume =
    !isRunning &&
    !isPendingSend &&
    lastMessage !== undefined &&
    ((lastMessage.role === "assistant" &&
      lastMessage.meta?.cancelledBy === "app") ||
      lastMessage.role === "user");

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-zinc-950">
      {/* 线程顶部信息栏 */}
      <div className="flex items-center justify-between gap-3 border-b border-zinc-800/80 px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-zinc-100">
              {thread.title}
            </h1>
            <span
              className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                thread.provider === "codex"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-indigo-500/30 bg-indigo-500/10 text-indigo-300"
              }`}
            >
              {providerLabel}
            </span>
            {thread.branch && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                <GitBranch className="h-3 w-3 text-indigo-400" />
                {thread.branch}
              </span>
            )}
            {thread.model && (
              <span className="hidden shrink-0 rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-400 sm:inline">
                {thread.model}
              </span>
            )}
          </div>
          <p className="truncate font-mono text-[11px] text-zinc-500">
            {project.path}
          </p>
        </div>

        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[11px] ${
            isRunning
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : thread.status === "error"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-zinc-800 bg-zinc-900/80 text-zinc-400"
          }`}
        >
          {isRunning && <Loader2 className="h-3 w-3 animate-spin" />}
          {isRunning ? "running" : thread.status}
        </span>
      </div>

      {/* 消息流区域 */}
      <div className="flex-1 overflow-y-auto px-5 py-5">
        {messages.length === 0 && !isRunning ? (
          <div className="mx-auto flex h-full max-w-xl flex-col items-center justify-center text-center">
            <p className="text-sm font-medium text-zinc-200">
              已接入本机 {providerLabel} CLI
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
              试着让它分析当前仓库结构、解释某个文件，或做一次小改动。
              你可以实时看到思考过程、工具调用卡片和增量输出，也能随时点击「停止」中断执行。
            </p>

            <div className="mt-6 space-y-2">
              <div className="text-xs font-medium text-zinc-400">选谁来做</div>
              <div className="inline-flex gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-1.5">
                {AGENT_PROVIDERS.map((provider) => {
                  const selected = thread.provider === provider;
                  return (
                    <button
                      key={provider}
                      type="button"
                      aria-pressed={selected}
                      disabled={!connected || isPendingSend}
                      onClick={() => onSetProvider(thread.id, provider)}
                      className={`rounded-lg px-4 py-1.5 text-xs font-medium transition ${
                        selected
                          ? "bg-indigo-500 text-white shadow-sm"
                          : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200"
                      } disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                      {AGENT_LABELS[provider]}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-zinc-500">
                发出第一句话后就固定，想换请新建对话
              </p>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const authorLabel = isUser
                ? "You"
                : AGENT_LABELS[msg.meta?.provider ?? "claude"];
              const isFailed = Boolean(msg.meta?.failed);
              const errorText = msg.meta?.error;
              const hasRichBlocks = Boolean(
                msg.blocks?.some((b) => b.type !== "text"),
              );
              const renderErrorOnly =
                Boolean(errorText) &&
                errorText === msg.content &&
                !hasRichBlocks;
              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 rounded-xl border p-4 ${
                    isUser
                      ? "border-indigo-500/20 bg-indigo-500/[0.06]"
                      : "border-zinc-800/90 bg-zinc-900/60"
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      isUser
                        ? "bg-indigo-500/20 text-indigo-300"
                        : "bg-emerald-500/15 text-emerald-300"
                    }`}
                  >
                    {isUser ? (
                      <User className="h-4 w-4" />
                    ) : (
                      <Bot className="h-4 w-4" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-300">
                        {authorLabel}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {new Date(msg.createdAt).toLocaleTimeString("zh-CN", {
                          hour12: false,
                        })}
                      </span>
                    </div>

                    {renderErrorOnly ? (
                      <div className="whitespace-pre-wrap break-words rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm leading-relaxed text-rose-200">
                        {msg.content}
                      </div>
                    ) : (
                      <>
                        {msg.blocks && msg.blocks.length > 0 ? (
                          <MessageBlocks blocks={msg.blocks} />
                        ) : msg.content ? (
                          <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-100">
                            {msg.content}
                          </div>
                        ) : null}

                        {errorText && (
                          <div className="whitespace-pre-wrap break-words rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed text-rose-200">
                            {errorText}
                          </div>
                        )}
                      </>
                    )}

                    {msg.meta && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-[10px] text-zinc-500">
                        {msg.meta.model && <span>{msg.meta.model}</span>}
                        {typeof msg.meta.durationMs === "number" && (
                          <span>
                            · {(msg.meta.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                        {typeof msg.meta.costUsd === "number" && (
                          <span>· ${msg.meta.costUsd.toFixed(4)}</span>
                        )}
                        {isFailed && (
                          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300">
                            出错
                          </span>
                        )}
                        {msg.meta.cancelled && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                            {msg.meta.cancelledBy === "app"
                              ? "应用关闭时中断"
                              : "已中断"}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* 正在流式生成中的 Assistant 回合 */}
            {streamingTurn && (
              <div className="flex gap-3 rounded-xl border border-emerald-500/30 bg-zinc-900/70 p-4">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>

                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-emerald-300">
                      {providerLabel} 正在执行…
                    </span>
                  </div>

                  {streamingTurn.blocks.length > 0 ? (
                    <MessageBlocks blocks={streamingTurn.blocks} streaming />
                  ) : (
                    <div className="text-xs text-zinc-500">
                      正在启动 {providerLabel} CLI 并建立会话…
                    </div>
                  )}
                </div>
              </div>
            )}

            {canResume && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                <span>上次应用关闭，任务停在这里。</span>
                <button
                  type="button"
                  disabled={!connected}
                  onClick={() => onSendMessage(thread.id, RESUME_PROMPT)}
                  className="shrink-0 rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  继续
                </button>
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      {/* 底部输入框 + 权限模式切换 + 发送/停止按钮 */}
      <div className="border-t border-zinc-800/80 bg-zinc-950/90 p-4">
        <div className="mx-auto max-w-3xl space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5">
              <Shield className="h-3.5 w-3.5 text-zinc-500" />
              <span className="text-zinc-500">权限模式：</span>
              <div className="flex gap-1">
                {permissionOptions.map((opt) => {
                  const selected = thread.permissionMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      disabled={!connected || isBusy}
                      onClick={() => onSetPermissionMode(thread.id, opt.value)}
                      title={opt.hint}
                      className={`rounded-md px-2 py-0.5 transition ${
                        selected
                          ? "bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-500/40"
                          : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                      } disabled:opacity-50`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {thread.sessionId && (
              <span className="hidden font-mono text-[10px] text-zinc-500 sm:inline">
                session: {thread.sessionId.slice(0, 8)}…
              </span>
            )}
          </div>

          <div className="flex items-end gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-2.5 focus-within:border-indigo-500/50">
            <textarea
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={
                !connected
                  ? "正在重连本地服务..."
                  : isRunning
                    ? `${providerLabel} 正在执行当前回合，你可以点击右侧「停止」随时中断`
                    : `给 ${providerLabel} 下达任务…（Enter 发送，Shift + Enter 换行）`
              }
              disabled={!connected || isBusy}
              className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-1.5 py-1 text-sm text-zinc-100 outline-none placeholder:text-zinc-500 disabled:opacity-50"
            />

            {isRunning ? (
              <button
                type="button"
                onClick={() => onCancelTurn(thread.id)}
                className="flex h-9 items-center gap-1.5 rounded-lg bg-rose-500/90 px-3.5 text-xs font-medium text-white transition hover:bg-rose-500"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                停止
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!connected || isPendingSend || !draft.trim()}
                className="flex h-9 items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
              >
                <Send className="h-3.5 w-3.5" />
                发送
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
