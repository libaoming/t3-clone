import { useEffect, useRef, useState } from "react";
import { Monitor, PanelRight } from "lucide-react";
import type {
  AgentProvider,
  ClientMessage,
  MessageBlock,
  PermissionMode,
  ProjectSummary,
  ServerMessage,
  ThreadMessage,
  ThreadSummary,
  ToolCallBlock,
} from "@t3-clone/shared";
import { InspectorPanel, type WireLogEntry } from "./components/InspectorPanel";
import { Sidebar } from "./components/Sidebar";
import { ThreadView, type StreamingTurnState } from "./components/ThreadView";

const WS_URL = import.meta.env.VITE_SERVER_WS_URL ?? "ws://127.0.0.1:4310/ws";

type ConnectionStatus = "connecting" | "connected" | "disconnected";

function applyDeltaBlock(
  blocks: MessageBlock[],
  kind: "thinking" | "text",
  delta: string,
): MessageBlock[] {
  const next = [...blocks];
  const last = next[next.length - 1];
  if (last && last.type === kind) {
    next[next.length - 1] = { ...last, text: last.text + delta };
  } else {
    next.push({ type: kind, text: delta });
  }
  return next;
}

function upsertToolBlock(
  blocks: MessageBlock[],
  toolCall: ToolCallBlock,
): MessageBlock[] {
  const idx = blocks.findIndex(
    (b) => b.type === "tool_call" && b.id === toolCall.id,
  );
  if (idx === -1) {
    return [...blocks, toolCall];
  }
  const next = [...blocks];
  next[idx] = toolCall;
  return next;
}

function applyToolResultBlock(
  blocks: MessageBlock[],
  toolUseId: string,
  output: string,
  isError: boolean,
): MessageBlock[] {
  return blocks.map((b) =>
    b.type === "tool_call" && b.id === toolUseId
      ? { ...b, output, isError, status: isError ? "error" : "done" }
      : b,
  );
}

export function App() {
  const wsRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [serverVersion, setServerVersion] = useState<string>("—");
  const [dbPath, setDbPath] = useState<string>("");
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [showInspector, setShowInspector] = useState(true);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [messagesByThread, setMessagesByThread] = useState<
    Record<string, ThreadMessage[]>
  >({});
  const [streamingByThread, setStreamingByThread] = useState<
    Record<string, StreamingTurnState>
  >({});
  const [pendingSendByThread, setPendingSendByThread] = useState<
    Record<string, boolean>
  >({});

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null,
  );
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [wireLogs, setWireLogs] = useState<WireLogEntry[]>([]);

  const desktopBridge = window.desktopBridge;
  const isDesktop = Boolean(desktopBridge);

  const appendLog = (
    direction: "in" | "out",
    payload: ClientMessage | ServerMessage,
  ) => {
    const entry: WireLogEntry = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      direction,
      timestamp: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      payload,
    };
    setWireLogs((prev) => [entry, ...prev].slice(0, 50));
  };

  const sendCommand = (command: ClientMessage): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorBanner("WebSocket 尚未连接，无法发送命令");
      return false;
    }
    setErrorBanner(null);
    ws.send(JSON.stringify(command));
    appendLog("out", command);
    return true;
  };

  useEffect(() => {
    let closedByCleanup = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      setStatus("connecting");
      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.addEventListener("open", () => {
        setStatus("connected");
        setErrorBanner(null);
      });

      ws.addEventListener("message", (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as ServerMessage;
          appendLog("in", msg);

          switch (msg.type) {
            case "welcome":
              setServerVersion(msg.serverVersion);
              setDbPath(msg.dbPath);
              setProjects(msg.projects);
              setThreads(msg.threads);
              setSelectedThreadId((curr) => {
                if (curr && msg.threads.some((t) => t.id === curr)) return curr;
                return msg.threads[0]?.id ?? null;
              });
              setSelectedProjectId((curr) => {
                if (curr && msg.projects.some((p) => p.id === curr)) return curr;
                return (
                  msg.threads[0]?.projectId ?? msg.projects[0]?.id ?? null
                );
              });
              break;

            case "pong":
              setLatencyMs(Date.now() - msg.sentAt);
              break;

            case "project.registered":
              setProjects((prev) => {
                const exists = prev.some((p) => p.id === msg.project.id);
                return exists ? prev : [msg.project, ...prev];
              });
              setSelectedProjectId(msg.project.id);
              break;

            case "project.deleted":
              setProjects((prev) => prev.filter((p) => p.id !== msg.projectId));
              setThreads((prev) =>
                prev.filter((t) => t.projectId !== msg.projectId),
              );
              setSelectedProjectId((curr) =>
                curr === msg.projectId ? null : curr,
              );
              break;

            case "thread.created":
              setThreads((prev) => [
                msg.thread,
                ...prev.filter((t) => t.id !== msg.thread.id),
              ]);
              setSelectedProjectId(msg.thread.projectId);
              setSelectedThreadId(msg.thread.id);
              break;

            case "thread.updated":
              setThreads((prev) =>
                prev
                  .map((t) => (t.id === msg.thread.id ? msg.thread : t))
                  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
              );
              break;

            case "thread.deleted":
              setThreads((prev) => prev.filter((t) => t.id !== msg.threadId));
              setMessagesByThread((prev) => {
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              setStreamingByThread((prev) => {
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              setPendingSendByThread((prev) => {
                if (!prev[msg.threadId]) return prev;
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              setSelectedThreadId((curr) =>
                curr === msg.threadId ? null : curr,
              );
              break;

            case "thread.messages":
              setMessagesByThread((prev) => ({
                ...prev,
                [msg.threadId]: msg.messages,
              }));
              break;

            case "message.created":
              setMessagesByThread((prev) => {
                const existing = prev[msg.message.threadId] ?? [];
                if (existing.some((m) => m.id === msg.message.id)) return prev;
                return {
                  ...prev,
                  [msg.message.threadId]: [...existing, msg.message],
                };
              });
              setThreads((prev) =>
                prev
                  .map((t) => (t.id === msg.thread.id ? msg.thread : t))
                  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
              );
              break;

            case "turn.started":
              setPendingSendByThread((prev) => {
                if (!prev[msg.threadId]) return prev;
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              setThreads((prev) =>
                prev.map((t) => (t.id === msg.thread.id ? msg.thread : t)),
              );
              setStreamingByThread((prev) => ({
                ...prev,
                [msg.threadId]: { messageId: msg.messageId, blocks: [] },
              }));
              break;

            case "turn.delta":
              setStreamingByThread((prev) => {
                const curr = prev[msg.threadId] ?? {
                  messageId: msg.messageId,
                  blocks: [],
                };
                return {
                  ...prev,
                  [msg.threadId]: {
                    ...curr,
                    blocks: applyDeltaBlock(curr.blocks, msg.kind, msg.delta),
                  },
                };
              });
              break;

            case "turn.tool_start":
              setStreamingByThread((prev) => {
                const curr = prev[msg.threadId] ?? {
                  messageId: msg.messageId,
                  blocks: [],
                };
                return {
                  ...prev,
                  [msg.threadId]: {
                    ...curr,
                    blocks: upsertToolBlock(curr.blocks, msg.toolCall),
                  },
                };
              });
              break;

            case "turn.tool_result":
              setStreamingByThread((prev) => {
                const curr = prev[msg.threadId];
                if (!curr) return prev;
                return {
                  ...prev,
                  [msg.threadId]: {
                    ...curr,
                    blocks: applyToolResultBlock(
                      curr.blocks,
                      msg.toolUseId,
                      msg.output,
                      msg.isError,
                    ),
                  },
                };
              });
              break;

            case "turn.completed":
              setPendingSendByThread((prev) => {
                if (!prev[msg.threadId]) return prev;
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              setStreamingByThread((prev) => {
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              setMessagesByThread((prev) => {
                const existing = prev[msg.threadId] ?? [];
                if (existing.some((m) => m.id === msg.message.id)) return prev;
                return {
                  ...prev,
                  [msg.threadId]: [...existing, msg.message],
                };
              });
              setThreads((prev) =>
                prev
                  .map((t) => (t.id === msg.thread.id ? msg.thread : t))
                  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
              );
              break;

            case "turn.error":
              setPendingSendByThread((prev) => {
                if (!prev[msg.threadId]) return prev;
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              setStreamingByThread((prev) => {
                const next = { ...prev };
                delete next[msg.threadId];
                return next;
              });
              if (msg.message) {
                const savedMsg = msg.message;
                setMessagesByThread((prev) => {
                  const existing = prev[msg.threadId] ?? [];
                  if (existing.some((m) => m.id === savedMsg.id)) return prev;
                  return {
                    ...prev,
                    [msg.threadId]: [...existing, savedMsg],
                  };
                });
              }
              setThreads((prev) =>
                prev.map((t) => (t.id === msg.thread.id ? msg.thread : t)),
              );
              setErrorBanner(msg.error);
              break;

            case "error":
              setPendingSendByThread({});
              setErrorBanner(msg.message);
              break;
          }
        } catch {
          setErrorBanner("收到无法解析的服务端消息");
        }
      });

      ws.addEventListener("close", () => {
        setStatus("disconnected");
        setPendingSendByThread({});
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      });
    };

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  useEffect(() => {
    if (status === "connected" && selectedThreadId) {
      sendCommand({ type: "thread.loadMessages", threadId: selectedThreadId });
    }
  }, [status, selectedThreadId]);

  const selectedThread =
    threads.find((t) => t.id === selectedThreadId) ?? null;
  const selectedProject =
    projects.find(
      (p) => p.id === (selectedThread?.projectId ?? selectedProjectId),
    ) ?? null;

  const activeMessages = selectedThread
    ? (messagesByThread[selectedThread.id] ?? [])
    : [];
  const activeStreamingTurn = selectedThread
    ? (streamingByThread[selectedThread.id] ?? null)
    : null;
  const activePendingSend = selectedThread
    ? Boolean(pendingSendByThread[selectedThread.id])
    : false;

  const handleAddProjectClick = async () => {
    if (!desktopBridge) return;
    const picked = await desktopBridge.selectDirectory();
    if (picked) {
      sendCommand({ type: "project.register", path: picked });
    }
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* 顶部标题栏 */}
      <header className="titlebar-drag flex h-11 shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-950/90 px-4">
        <div
          className={`flex items-center gap-2.5 ${
            isDesktop && desktopBridge?.platform === "darwin" ? "pl-16" : ""
          }`}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded bg-indigo-500/20 text-xs font-semibold text-indigo-300 ring-1 ring-indigo-500/40">
            T3
          </span>
          <span className="text-sm font-medium tracking-tight text-zinc-200">
            T3 Clone
          </span>
          <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400">
            Claude + Codex
          </span>
        </div>

        <div className="titlebar-no-drag flex items-center gap-2.5 text-xs">
          <span className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 text-zinc-400">
            <Monitor className="h-3.5 w-3.5 text-zinc-500" />
            {isDesktop ? `Electron (${desktopBridge?.platform})` : "Browser"}
          </span>

          <span className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 px-2.5 py-1">
            <span
              className={`h-2 w-2 rounded-full ${
                status === "connected"
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]"
                  : status === "connecting"
                    ? "bg-amber-400 animate-pulse"
                    : "bg-rose-500"
              }`}
            />
            <span className="text-zinc-300">
              {status === "connected"
                ? `已连接 ${serverVersion}`
                : status === "connecting"
                  ? "连接中..."
                  : "重连中..."}
            </span>
          </span>

          <button
            type="button"
            onClick={() => setShowInspector((prev) => !prev)}
            className={`rounded-md border p-1.5 transition ${
              showInspector
                ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
            }`}
            title="显示 / 隐藏右侧检查面板"
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {errorBanner && (
        <div className="flex items-start justify-between border-b border-rose-500/30 bg-rose-500/10 px-5 py-2 text-xs text-rose-300">
          <span className="min-w-0 whitespace-pre-wrap break-words">
            {errorBanner}
          </span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="ml-3 shrink-0 rounded px-1.5 py-0.5 text-[11px] hover:bg-rose-500/20"
          >
            关闭
          </button>
        </div>
      )}

      {/* 三栏主体 */}
      <div className="flex min-h-0 flex-1">
        <Sidebar
          isDesktop={isDesktop}
          projects={projects}
          threads={threads}
          selectedProjectId={selectedProject?.id ?? null}
          selectedThreadId={selectedThread?.id ?? null}
          onAddProjectClick={() => void handleAddProjectClick()}
          onRegisterManualPath={(dirPath) =>
            sendCommand({ type: "project.register", path: dirPath })
          }
          onDeleteProject={(projectId) =>
            sendCommand({ type: "project.delete", projectId })
          }
          onSelectProject={(projectId) => {
            setSelectedProjectId(projectId);
            const firstThread = threads.find((t) => t.projectId === projectId);
            setSelectedThreadId(firstThread?.id ?? null);
          }}
          onCreateThread={(projectId) =>
            sendCommand({ type: "thread.create", projectId })
          }
          onSelectThread={(threadId) => {
            const target = threads.find((t) => t.id === threadId);
            if (target) setSelectedProjectId(target.projectId);
            setSelectedThreadId(threadId);
          }}
          onRenameThread={(threadId, title) =>
            sendCommand({ type: "thread.rename", threadId, title })
          }
          onDeleteThread={(threadId) =>
            sendCommand({ type: "thread.delete", threadId })
          }
        />

        <ThreadView
          project={selectedProject}
          thread={selectedThread}
          messages={activeMessages}
          streamingTurn={activeStreamingTurn}
          isPendingSend={activePendingSend}
          connected={status === "connected"}
          onCreateThread={(projectId) =>
            sendCommand({ type: "thread.create", projectId })
          }
          onSetProvider={(threadId: string, provider: AgentProvider) => {
            sendCommand({ type: "thread.setProvider", threadId, provider });
          }}
          onSetPermissionMode={(
            threadId: string,
            permissionMode: PermissionMode,
          ) => {
            sendCommand({
              type: "thread.setPermissionMode",
              threadId,
              permissionMode,
            });
          }}
          onSendMessage={(threadId: string, content: string) => {
            if (
              sendCommand({
                type: "message.send",
                threadId,
                content,
              })
            ) {
              setPendingSendByThread((prev) => ({ ...prev, [threadId]: true }));
            }
          }}
          onCancelTurn={(threadId) =>
            sendCommand({ type: "turn.cancel", threadId })
          }
        />

        {showInspector && (
          <InspectorPanel
            wsUrl={WS_URL}
            dbPath={dbPath}
            latencyMs={latencyMs}
            projectCount={projects.length}
            threadCount={threads.length}
            selectedProject={selectedProject}
            selectedThread={selectedThread}
            wireLogs={wireLogs}
            onPing={() => sendCommand({ type: "ping", sentAt: Date.now() })}
          />
        )}
      </div>
    </div>
  );
}
