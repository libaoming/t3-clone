import { useState } from "react";
import { Activity, Database, GitBranch, Radio } from "lucide-react";
import { AGENT_LABELS } from "@t3-clone/shared";
import type {
  ClientMessage,
  ProjectSummary,
  ServerMessage,
  ThreadSummary,
} from "@t3-clone/shared";

export interface WireLogEntry {
  id: string;
  direction: "in" | "out";
  timestamp: string;
  payload: ClientMessage | ServerMessage;
}

interface InspectorPanelProps {
  wsUrl: string;
  dbPath: string;
  latencyMs: number | null;
  projectCount: number;
  threadCount: number;
  selectedProject: ProjectSummary | null;
  selectedThread: ThreadSummary | null;
  wireLogs: WireLogEntry[];
  onPing: () => void;
}

export function InspectorPanel({
  wsUrl,
  dbPath,
  latencyMs,
  projectCount,
  threadCount,
  selectedProject,
  selectedThread,
  wireLogs,
  onPing,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<"workspace" | "wire">("workspace");

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-zinc-800/80 bg-zinc-900/30">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-2.5 py-2">
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setTab("workspace")}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
              tab === "workspace"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            工作区
          </button>
          <button
            type="button"
            onClick={() => setTab("wire")}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
              tab === "wire"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            抓包
            <span className="rounded bg-zinc-800/90 px-1 font-mono text-[10px] text-zinc-400">
              {wireLogs.length}
            </span>
          </button>
        </div>

        <button
          type="button"
          onClick={onPing}
          className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-indigo-500/40 hover:text-indigo-200"
          title="测试本地 WebSocket 往返延迟"
        >
          <Radio className="h-3 w-3 text-indigo-400" />
          {latencyMs !== null ? `${latencyMs}ms` : "Ping"}
        </button>
      </div>

      {tab === "workspace" ? (
        <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
          <section className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
            <div className="font-medium text-zinc-300">SQLite 持久化状态</div>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-md bg-zinc-900/90 p-2">
                <div className="text-[11px] text-zinc-500">Projects</div>
                <div className="mt-0.5 text-base font-semibold text-zinc-100">
                  {projectCount}
                </div>
              </div>
              <div className="rounded-md bg-zinc-900/90 p-2">
                <div className="text-[11px] text-zinc-500">Threads</div>
                <div className="mt-0.5 text-base font-semibold text-zinc-100">
                  {threadCount}
                </div>
              </div>
            </div>
            <div>
              <div className="text-[11px] text-zinc-500">数据库文件</div>
              <div className="mt-0.5 break-all font-mono text-[11px] text-zinc-400">
                {dbPath || "—"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-zinc-500">WebSocket 端点</div>
              <div className="mt-0.5 break-all font-mono text-[11px] text-zinc-400">
                {wsUrl}
              </div>
            </div>
          </section>

          {selectedThread && selectedProject && (
            <section className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
              <div className="font-medium text-zinc-300">当前线程元数据</div>
              <dl className="space-y-1.5 font-mono text-[11px]">
                <div>
                  <dt className="text-zinc-500">Thread ID</dt>
                  <dd className="break-all text-zinc-300">
                    {selectedThread.id}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Branch</dt>
                  <dd className="text-zinc-300">
                    {selectedThread.branch ?? "非 Git 目录"}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Model</dt>
                  <dd className="text-zinc-300">
                    {selectedThread.model ?? "待首次执行探测"}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">
                    {AGENT_LABELS[selectedThread.provider]} Session
                  </dt>
                  <dd className="break-all text-zinc-300">
                    {selectedThread.sessionId ?? "尚未建立会话"}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Updated</dt>
                  <dd className="text-zinc-300">
                    {new Date(selectedThread.updatedAt).toLocaleString("zh-CN")}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          <section className="rounded-lg border border-dashed border-zinc-800 p-3.5 text-center text-zinc-500">
            <GitBranch className="mx-auto mb-2 h-4 w-4 text-zinc-600" />
            M4 将在这里展示当前线程独立 Worktree 的文件改动列表与实时 Diff。
          </section>
        </div>
      ) : (
        <div className="flex-1 space-y-2 overflow-y-auto p-3 font-mono text-[11px]">
          {wireLogs.length === 0 ? (
            <div className="py-8 text-center text-zinc-500">
              等待 WebSocket 事件...
            </div>
          ) : (
            wireLogs.map((log) => (
              <div
                key={log.id}
                className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2"
              >
                <div className="mb-1 flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      log.direction === "out"
                        ? "bg-sky-500/20 text-sky-300"
                        : "bg-emerald-500/20 text-emerald-300"
                    }`}
                  >
                    {log.direction === "out" ? "OUT" : "IN"}
                  </span>
                  <span className="text-[10px] text-zinc-500">
                    {log.timestamp}
                  </span>
                  <span className="truncate text-zinc-300">
                    {log.payload.type}
                  </span>
                </div>
                <pre className="overflow-x-auto whitespace-pre-wrap break-all text-zinc-400">
                  {JSON.stringify(log.payload, null, 2)}
                </pre>
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
