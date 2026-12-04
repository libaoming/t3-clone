import { useEffect, useRef, useState } from "react";
import {
  Bot,
  GitBranch,
  MessageSquarePlus,
  Send,
  Sparkles,
  User,
} from "lucide-react";
import type {
  ProjectSummary,
  ThreadMessage,
  ThreadSummary,
} from "@t3-clone/shared";

interface ThreadViewProps {
  project: ProjectSummary | null;
  thread: ThreadSummary | null;
  messages: ThreadMessage[];
  connected: boolean;
  onCreateThread: (projectId: string) => void;
  onSendMessage: (threadId: string, content: string) => void;
}

export function ThreadView({
  project,
  thread,
  messages,
  connected,
  onCreateThread,
  onSendMessage,
}: ThreadViewProps) {
  const [draft, setDraft] = useState("");
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, thread?.id]);

  const handleSubmit = () => {
    if (!thread || !draft.trim() || !connected) return;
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
            点击左上角「打开目录」选择一个代码仓库。M2 已启用本地 SQLite
            持久化，添加后的项目、线程与消息在关闭应用后都会完整保留。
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
            每个线程对应一个独立任务上下文（M4 将为每个线程自动隔离独立的 Git
            Worktree）。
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

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-zinc-950">
      {/* 线程顶部信息栏 */}
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-zinc-100">
              {thread.title}
            </h1>
            {thread.branch && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                <GitBranch className="h-3 w-3 text-indigo-400" />
                {thread.branch}
              </span>
            )}
          </div>
          <p className="truncate font-mono text-[11px] text-zinc-500">
            {project.path}
          </p>
        </div>

        <span className="shrink-0 rounded-md border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 font-mono text-[11px] text-zinc-400">
          status: <span className="text-zinc-200">{thread.status}</span>
        </span>
      </div>

      {/* 消息流区域 */}
      <div className="flex-1 overflow-y-auto px-5 py-5">
        {messages.length === 0 ? (
          <div className="mx-auto flex h-full max-w-xl flex-col items-center justify-center text-center">
            <p className="text-sm font-medium text-zinc-300">
              开始你的第一条指令
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
              发送首条消息后，后端会在同一个 SQLite
              事务中保存消息并自动提炼线程标题。你可以关闭窗口重启验证持久化效果。
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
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

                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-300">
                        {isUser ? "You" : "Agent"}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {new Date(msg.createdAt).toLocaleTimeString("zh-CN", {
                          hour12: false,
                        })}
                      </span>
                    </div>
                    <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-100">
                      {msg.content}
                    </div>
                  </div>
                </div>
              );
            })}

            {messages[messages.length - 1]?.role === "user" && (
              <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-900/30 px-4 py-2.5 text-xs text-zinc-500">
                消息已通过 WebSocket 写入 SQLite 并完成广播。下一阶段（M3）将在这里接通本地{" "}
                <code className="text-zinc-300">claude --output-format stream-json</code>{" "}
                流式输出与工具调用卡片。
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      {/* 底部输入框 */}
      <div className="border-t border-zinc-800/80 bg-zinc-950/90 p-4">
        <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-2.5 focus-within:border-indigo-500/50">
          <textarea
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // 注意判断 isComposing：避免中文输入法按回车选字时误发送消息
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
              connected
                ? "输入指令…（Enter 发送，Shift + Enter 换行）"
                : "正在重连本地服务..."
            }
            disabled={!connected}
            className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-1.5 py-1 text-sm text-zinc-100 outline-none placeholder:text-zinc-500 disabled:opacity-50"
          />
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!connected || !draft.trim()}
            className="flex h-9 items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            <Send className="h-3.5 w-3.5" />
            发送
          </button>
        </div>
      </div>
    </main>
  );
}
