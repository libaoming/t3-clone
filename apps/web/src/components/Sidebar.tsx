import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderPlus,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { AGENT_LABELS } from "@t3-clone/shared";
import type { ProjectSummary, ThreadSummary } from "@t3-clone/shared";

interface SidebarProps {
  isDesktop: boolean;
  projects: ProjectSummary[];
  threads: ThreadSummary[];
  selectedProjectId: string | null;
  selectedThreadId: string | null;
  onAddProjectClick: () => void;
  onRegisterManualPath: (path: string) => void;
  onDeleteProject: (projectId: string) => void;
  onSelectProject: (projectId: string) => void;
  onCreateThread: (projectId: string) => void;
  onSelectThread: (threadId: string) => void;
  onRenameThread: (threadId: string, title: string) => void;
  onDeleteThread: (threadId: string) => void;
}

export function Sidebar({
  isDesktop,
  projects,
  threads,
  selectedProjectId,
  selectedThreadId,
  onAddProjectClick,
  onRegisterManualPath,
  onDeleteProject,
  onSelectProject,
  onCreateThread,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
}: SidebarProps) {
  const [manualPath, setManualPath] = useState("");
  const [collapsedProjects, setCollapsedProjects] = useState<
    Record<string, boolean>
  >({});
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  const toggleProject = (projectId: string) => {
    setCollapsedProjects((prev) => ({
      ...prev,
      [projectId]: !prev[projectId],
    }));
  };

  const startRename = (thread: ThreadSummary) => {
    setEditingThreadId(thread.id);
    setEditingTitle(thread.title);
  };

  const commitRename = () => {
    if (editingThreadId && editingTitle.trim()) {
      onRenameThread(editingThreadId, editingTitle.trim());
    }
    setEditingThreadId(null);
    setEditingTitle("");
  };

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/40">
      <div className="flex items-center justify-between px-3.5 py-3">
        <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          Projects
        </span>
        {isDesktop && (
          <button
            type="button"
            onClick={onAddProjectClick}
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
            if (!manualPath.trim()) return;
            onRegisterManualPath(manualPath.trim());
            setManualPath("");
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

      <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-4">
        {projects.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-xs leading-relaxed text-zinc-500">
            还没有添加项目。
            <br />
            点击上方按钮选一个本地代码目录，项目与线程会自动持久化到 SQLite。
          </div>
        ) : (
          projects.map((project) => {
            const isCollapsed = Boolean(collapsedProjects[project.id]);
            const projectThreads = threads.filter(
              (t) => t.projectId === project.id,
            );
            const isProjectSelected = project.id === selectedProjectId;

            return (
              <div key={project.id} className="space-y-0.5">
                {/* 项目行 */}
                <div
                  className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 transition ${
                    isProjectSelected && !selectedThreadId
                      ? "bg-zinc-800/80 text-zinc-100"
                      : "text-zinc-300 hover:bg-zinc-800/40"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleProject(project.id)}
                    className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                    title={isCollapsed ? "展开线程" : "折叠线程"}
                  >
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onSelectProject(project.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    title={project.path}
                  >
                    <FolderGit2 className="h-4 w-4 shrink-0 text-indigo-400" />
                    <span className="truncate text-xs font-semibold">
                      {project.name}
                    </span>
                  </button>

                  <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => onCreateThread(project.id)}
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-700/80 hover:text-zinc-100"
                      title="新建线程"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteProject(project.id)}
                      className="rounded p-1 text-zinc-500 hover:bg-rose-500/20 hover:text-rose-300"
                      title="移除项目（级联删除其线程）"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* 项目下的线程列表 */}
                {!isCollapsed && (
                  <div className="ml-4 space-y-0.5 border-l border-zinc-800/80 pl-2">
                    {projectThreads.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => onCreateThread(project.id)}
                        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] text-zinc-500 transition hover:bg-zinc-800/40 hover:text-zinc-300"
                      >
                        <Plus className="h-3 w-3" />
                        新建第一个线程
                      </button>
                    ) : (
                      projectThreads.map((thread) => {
                        const active = thread.id === selectedThreadId;
                        const isEditing = editingThreadId === thread.id;

                        return (
                          <div
                            key={thread.id}
                            className={`group flex items-center gap-2 rounded-md px-2 py-1.5 transition ${
                              active
                                ? "bg-indigo-500/15 text-zinc-100 ring-1 ring-indigo-500/30"
                                : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                thread.status === "running"
                                  ? "bg-emerald-400 animate-pulse"
                                  : thread.status === "error"
                                    ? "bg-rose-400"
                                    : active
                                      ? "bg-indigo-400"
                                      : "bg-zinc-600"
                              }`}
                            />

                            {isEditing ? (
                              <input
                                autoFocus
                                value={editingTitle}
                                onChange={(e) =>
                                  setEditingTitle(e.target.value)
                                }
                                onBlur={commitRename}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                    commitRename();
                                  } else if (e.key === "Escape") {
                                    setEditingThreadId(null);
                                  }
                                }}
                                className="min-w-0 flex-1 rounded bg-zinc-950 px-1.5 py-0.5 text-xs text-zinc-100 outline-none ring-1 ring-indigo-500/60"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => onSelectThread(thread.id)}
                                onDoubleClick={() => startRename(thread)}
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                              >
                                <MessageSquare className="h-3 w-3 shrink-0 opacity-60" />
                                <span className="truncate text-xs">
                                  {thread.title}
                                </span>
                                <span
                                  className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    thread.provider === "codex"
                                      ? "bg-emerald-500/15 text-emerald-300"
                                      : "bg-indigo-500/15 text-indigo-300"
                                  }`}
                                >
                                  {AGENT_LABELS[thread.provider]}
                                </span>
                              </button>
                            )}

                            {!isEditing && (
                              <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => startRename(thread)}
                                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700/80 hover:text-zinc-200"
                                  title="重命名线程"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDeleteThread(thread.id)}
                                  className="rounded p-0.5 text-zinc-500 hover:bg-rose-500/20 hover:text-rose-300"
                                  title="删除线程"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
