import { useEffect, useRef, useState } from "react";
import {
  Activity,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Monitor,
  Radio,
  Send,
  Terminal,
} from "lucide-react";
import type {
  ClientMessage,
  ProjectSummary,
  ServerMessage,
} from "@t3-clone/shared";

const WS_URL = import.meta.env.VITE_SERVER_WS_URL ?? "ws://127.0.0.1:4310/ws";

type ConnectionStatus = "connecting" | "connected" | "disconnected";

interface WireLogEntry {
  id: string;
  direction: "in" | "out";
  timestamp: string;
  payload: ClientMessage | ServerMessage;
}

export function App() {
  const wsRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [serverVersion, setServerVersion] = useState<string>("—");
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null,
  );
  const [manualPath, setManualPath] = useState("");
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
    setWireLogs((prev) => [entry, ...prev].slice(0, 30));
  };

  const sendCommand = (command: ClientMessage) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorBanner("WebSocket 尚未连接，无法发送命令");
      return;
    }
    setErrorBanner(null);
    ws.send(JSON.stringify(command));
    appendLog("out", command);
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
              setProjects(msg.projects);
              if (msg.projects[0]) {
                setSelectedProjectId((curr) => curr ?? msg.projects[0].id);
              }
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
            case "error":
              setErrorBanner(msg.message);
              break;
          }
        } catch {
          setErrorBanner("收到无法解析的服务端消息");
        }
      });

      ws.addEventListener("close", () => {
        setStatus("disconnected");
        if (!closedByCleanup) {
          // 断线自动重连：开发时重启 server 后前端会自动恢复连接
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

  const handleAddProject = async () => {
    if (desktopBridge) {
      // 在 Electron 中调用 Preload 暴露的原生目录选择器
      const picked = await desktopBridge.selectDirectory();
      if (picked) {
        sendCommand({ type: "project.register", path: picked });
      }
      return;
    }

    if (manualPath.trim()) {
      sendCommand({ type: "project.register", path: manualPath.trim() });
      setManualPath("");
    }
  };

  const selectedProject =
    projects.find((p) => p.id === selectedProjectId) ?? null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* 顶部标题栏：在 macOS Electron 下留出红绿灯安全边距 */}
      <header className="titlebar-drag flex h-11 shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-950/90 px-4">
        <div
          className={`flex items-center gap-2.5 ${isDesktop && desktopBridge?.platform === "darwin" ? "pl-16" : ""}`}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded bg-indigo-500/20 text-xs font-semibold text-indigo-300 ring-1 ring-indigo-500/40">
            T3
          </span>
          <span className="text-sm font-medium tracking-tight text-zinc-200">
            T3 Clone
          </span>
          <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400">
            M1 架构骨架
          </span>
        </div>

        <div className="titlebar-no-drag flex items-center gap-3 text-xs">
          <span className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 text-zinc-400">
            <Monitor className="h-3.5 w-3.5 text-zinc-500" />
            {isDesktop ? `Electron (${desktopBridge?.platform})` : "Browser Mode"}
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
                  ? "连接服务中..."
                  : "连接断开（重连中）"}
            </span>
          </span>
        </div>
      </header>

      {/* 主体三栏工作台布局 */}
      <div className="flex min-h-0 flex-1">
        {/* 左栏：项目 & 线程导航 */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/40">
          <div className="flex items-center justify-between px-3.5 py-3">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
              Projects
            </span>
            {isDesktop && (
              <button
                type="button"
                onClick={handleAddProject}
                className="flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-800/80 px-2 py-1 text-xs text-zinc-200 transition hover:bg-zinc-700"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                打开目录
              </button>
            )}
          </div>

          {!isDesktop && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAddProject();
              }}
              className="mx-3 mb-3 flex gap-1.5"
            >
              <input
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder="/path/to/repo"
                className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-indigo-500/60"
              />
              <button
                type="submit"
                className="rounded-md bg-indigo-500/20 px-2.5 py-1.5 text-xs font-medium text-indigo-300 ring-1 ring-indigo-500/40 hover:bg-indigo-500/30"
              >
                添加
              </button>
            </form>
          )}

          <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-3">
            {projects.length === 0 ? (
              <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-xs leading-relaxed text-zinc-500">
                还没有添加项目。
                <br />
                点击上方按钮选一个本地代码目录，测试{" "}
                <code className="text-zinc-400">IPC → WS → Server</code> 全链路。
              </div>
            ) : (
              projects.map((project) => {
                const active = project.id === selectedProjectId;
                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => setSelectedProjectId(project.id)}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                      active
                        ? "bg-zinc-800/90 text-zinc-100 ring-1 ring-zinc-700/80"
                        : "text-zinc-400 hover:bg-zinc-800/40 hover:text-zinc-200"
                    }`}
                  >
                    <FolderGit2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">
                        {project.name}
                      </div>
                      <div className="truncate font-mono text-[11px] text-zinc-500">
                        {project.path}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* 中栏：主工作区 + M1 实时通信调试器 */}
        <main className="flex min-w-0 flex-1 flex-col bg-zinc-950">
          {errorBanner && (
            <div className="border-b border-rose-500/30 bg-rose-500/10 px-5 py-2 text-xs text-rose-300">
              {errorBanner}
            </div>
          )}

          <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-3">
            <div>
              <h1 className="text-sm font-semibold text-zinc-100">
                {selectedProject ? selectedProject.name : "欢迎来到 T3 Clone"}
              </h1>
              <p className="font-mono text-xs text-zinc-500">
                {selectedProject
                  ? selectedProject.path
                  : "M1 目标：验证 Electron 桌面壳 ↔ React UI ↔ Local WebSocket Server 三层打通"}
              </p>
            </div>

            <button
              type="button"
              onClick={() => sendCommand({ type: "ping", sentAt: Date.now() })}
              className="flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
            >
              <Radio className="h-3.5 w-3.5" />
              发送 Ping
              {latencyMs !== null && (
                <span className="ml-1 font-mono text-emerald-300">
                  {latencyMs}ms
                </span>
              )}
            </button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
            <section className="grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-3.5">
                <div className="text-xs text-zinc-500">WebSocket 地址</div>
                <div className="mt-1 truncate font-mono text-xs text-zinc-200">
                  {WS_URL}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-3.5">
                <div className="text-xs text-zinc-500">已注册项目</div>
                <div className="mt-1 text-lg font-semibold text-zinc-100">
                  {projects.length}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-3.5">
                <div className="text-xs text-zinc-500">最近往返延迟</div>
                <div className="mt-1 font-mono text-lg font-semibold text-emerald-400">
                  {latencyMs !== null ? `${latencyMs} ms` : "—"}
                </div>
              </div>
            </section>

            {/* 实时协议抓包面板：直观看到每一条 Client <-> Server 事件 */}
            <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-zinc-800/90 bg-zinc-900/40">
              <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-2.5">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-300">
                  <Activity className="h-3.5 w-3.5 text-indigo-400" />
                  实时事件流观察器（Protocol Wire Log）
                </div>
                <span className="text-[11px] text-zinc-500">
                  共 {wireLogs.length} 条记录
                </span>
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto p-3 font-mono text-xs">
                {wireLogs.length === 0 ? (
                  <div className="py-8 text-center text-zinc-500">
                    等待 WebSocket 事件...
                  </div>
                ) : (
                  wireLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2.5"
                    >
                      <div className="mb-1 flex items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            log.direction === "out"
                              ? "bg-sky-500/20 text-sky-300"
                              : "bg-emerald-500/20 text-emerald-300"
                          }`}
                        >
                          {log.direction === "out" ? "CLIENT → SERVER" : "SERVER → CLIENT"}
                        </span>
                        <span className="text-[11px] text-zinc-500">
                          {log.timestamp}
                        </span>
                      </div>
                      <pre className="overflow-x-auto whitespace-pre-wrap break-all text-zinc-300">
                        {JSON.stringify(log.payload, null, 2)}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </main>

        {/* 右栏：Diff / 终端占位区（M4 & M6 逐步填满） */}
        <aside className="hidden w-72 shrink-0 flex-col border-l border-zinc-800/80 bg-zinc-900/30 xl:flex">
          <div className="flex items-center gap-2 border-b border-zinc-800/80 px-4 py-3 text-xs font-medium text-zinc-400">
            <GitBranch className="h-3.5 w-3.5" />
            Workspace Inspector
          </div>
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-zinc-500">
            <div className="flex gap-2 text-zinc-600">
              <Send className="h-4 w-4" />
              <GitBranch className="h-4 w-4" />
              <Terminal className="h-4 w-4" />
            </div>
            <p className="leading-relaxed">
              右侧面板已预留：
              <br />
              M4 将在这里展示 Git Worktree 变更与 Diff，M6 接入内置终端。
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
