import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentProvider,
  MessageBlock,
  MessageMeta,
  MessageRole,
  ProjectSummary,
  ThreadMessage,
  ThreadStatus,
  PermissionMode,
  ThreadSummary,
} from "@t3-clone/shared";
import { DEFAULT_PERMISSION_MODE, PERMISSION_MODES } from "@t3-clone/shared";

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  created_at: string;
}

interface ThreadRow {
  id: string;
  project_id: string;
  provider: AgentProvider;
  permission_mode: PermissionMode;
  title: string;
  status: ThreadStatus;
  branch: string | null;
  session_id: string | null;
  model: string | null;
  created_at: string;
  updated_at: string;
}

/** 正在运行的 agent 进程，以及启动它的服务 */
export interface AgentProcess {
  pid: number;
  startedAt: string;
  ownerPid: number;
  ownerStartedAt: string;
}

interface MessageRow {
  id: string;
  thread_id: string;
  role: MessageRole;
  content: string;
  blocks_json: string | null;
  meta_json: string | null;
  created_at: string;
}

const DEFAULT_THREAD_TITLE = "New Thread";

function parseJson<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function mapProject(row: ProjectRow): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    createdAt: row.created_at,
  };
}

function mapThread(row: ThreadRow): ThreadSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    provider: row.provider,
    permissionMode: row.permission_mode,
    title: row.title,
    status: row.status,
    branch: row.branch,
    sessionId: row.session_id,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessage(row: MessageRow): ThreadMessage {
  return {
    id: row.id,
    threadId: row.thread_id,
    role: row.role,
    content: row.content,
    blocks: parseJson<MessageBlock[]>(row.blocks_json),
    meta: parseJson<MessageMeta>(row.meta_json),
    createdAt: row.created_at,
  };
}

function detectGitBranch(dirPath: string): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dirPath,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1500,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function deriveThreadTitle(content: string): string {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return DEFAULT_THREAD_TITLE;
  return firstLine.length > 42 ? `${firstLine.slice(0, 42)}…` : firstLine;
}

export class Store {
  readonly dbPath: string;
  private readonly db: Database;

  constructor(customDbPath?: string) {
    this.dbPath =
      customDbPath ??
      process.env.T3_CLONE_DB_PATH ??
      path.join(os.homedir(), ".t3-clone", "data.db");

    mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath, { create: true });

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'claude',
        permission_mode TEXT NOT NULL DEFAULT 'acceptEdits',
        status TEXT NOT NULL DEFAULT 'idle',
        branch TEXT,
        session_id TEXT,
        model TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        blocks_json TEXT,
        meta_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_processes (
        pid INTEGER PRIMARY KEY,
        started_at TEXT NOT NULL,
        owner_pid INTEGER NOT NULL,
        owner_started_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_threads_project_updated
        ON threads(project_id, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_messages_thread_created
        ON messages(thread_id, created_at ASC);
    `);

    // 增量无损迁移：兼容从 M2 升级上来的本地 data.db
    this.ensureColumn("threads", "provider", "TEXT NOT NULL DEFAULT 'claude'");
    this.ensureColumn("threads", "permission_mode", "TEXT NOT NULL DEFAULT 'acceptEdits'");
    this.ensureColumn("threads", "session_id", "TEXT");
    this.ensureColumn("threads", "model", "TEXT");
    this.ensureColumn("messages", "blocks_json", "TEXT");
    this.ensureColumn("messages", "meta_json", "TEXT");

    // 服务端重启兜底：如果上次异常退出导致某些线程停在 running，启动时归位为 idle
    this.db.exec("UPDATE threads SET status = 'idle' WHERE status = 'running'");
  }

  private ensureColumn(table: string, column: string, definition: string) {
    const cols = this.db
      .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
      .all();
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  /** 记下正在运行的 agent 进程，应用被强杀后重开时用来清理 */
  addAgentProcess(agent: AgentProcess) {
    this.db
      .query(
        `INSERT OR REPLACE INTO agent_processes (pid, started_at, owner_pid, owner_started_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(agent.pid, agent.startedAt, agent.ownerPid, agent.ownerStartedAt);
  }

  removeAgentProcess(pid: number) {
    this.db.query("DELETE FROM agent_processes WHERE pid = ?").run(pid);
  }

  listAgentProcesses(): AgentProcess[] {
    return this.db
      .query<AgentProcess, []>(
        `SELECT pid, started_at AS startedAt, owner_pid AS ownerPid, owner_started_at AS ownerStartedAt
         FROM agent_processes`,
      )
      .all();
  }

  close() {
    this.db.close();
  }

  listProjects(): ProjectSummary[] {
    const rows = this.db
      .query<ProjectRow, []>(
        "SELECT id, name, path, created_at FROM projects ORDER BY created_at DESC",
      )
      .all();
    return rows.map(mapProject);
  }

  getProject(projectId: string): ProjectSummary | null {
    const row = this.db
      .query<ProjectRow, [string]>(
        "SELECT id, name, path, created_at FROM projects WHERE id = ?",
      )
      .get(projectId);
    return row ? mapProject(row) : null;
  }

  registerProject(rawPath: string): ProjectSummary {
    const resolved = path.resolve(rawPath.trim());
    let stats;
    try {
      stats = statSync(resolved);
    } catch {
      throw new Error(`目录不存在: ${resolved}`);
    }
    if (!stats.isDirectory()) {
      throw new Error(`目标不是文件夹: ${resolved}`);
    }

    const existing = this.db
      .query<ProjectRow, [string]>(
        "SELECT id, name, path, created_at FROM projects WHERE path = ?",
      )
      .get(resolved);
    if (existing) {
      return mapProject(existing);
    }

    const project: ProjectSummary = {
      id: randomUUID(),
      name: path.basename(resolved) || resolved,
      path: resolved,
      createdAt: new Date().toISOString(),
    };

    this.db
      .query(
        "INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(project.id, project.name, project.path, project.createdAt);

    return project;
  }

  deleteProject(projectId: string): boolean {
    const result = this.db
      .query("DELETE FROM projects WHERE id = ?")
      .run(projectId);
    return result.changes > 0;
  }

  listThreads(): ThreadSummary[] {
    const rows = this.db
      .query<ThreadRow, []>(
        `SELECT id, project_id, provider, permission_mode, title, status, branch, session_id, model, created_at, updated_at
         FROM threads ORDER BY updated_at DESC`,
      )
      .all();
    return rows.map(mapThread);
  }

  listThreadsByProject(projectId: string): ThreadSummary[] {
    const rows = this.db
      .query<ThreadRow, [string]>(
        `SELECT id, project_id, provider, permission_mode, title, status, branch, session_id, model, created_at, updated_at
         FROM threads WHERE project_id = ? ORDER BY updated_at DESC`,
      )
      .all(projectId);
    return rows.map(mapThread);
  }

  getThread(threadId: string): ThreadSummary | null {
    const row = this.db
      .query<ThreadRow, [string]>(
        `SELECT id, project_id, provider, permission_mode, title, status, branch, session_id, model, created_at, updated_at
         FROM threads WHERE id = ?`,
      )
      .get(threadId);
    return row ? mapThread(row) : null;
  }

  createThread(projectId: string, rawTitle?: string): ThreadSummary {
    const project = this.getProject(projectId);
    if (!project) {
      throw new Error(`项目不存在: ${projectId}`);
    }

    const now = new Date().toISOString();
    const title = rawTitle?.trim() || DEFAULT_THREAD_TITLE;
    const branch = detectGitBranch(project.path);

    const thread: ThreadSummary = {
      id: randomUUID(),
      projectId: project.id,
      provider: "claude",
      permissionMode: DEFAULT_PERMISSION_MODE,
      title,
      status: "idle",
      branch,
      sessionId: null,
      model: null,
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .query(
        `INSERT INTO threads (id, project_id, provider, permission_mode, title, status, branch, session_id, model, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        thread.id,
        thread.projectId,
        thread.provider,
        thread.permissionMode,
        thread.title,
        thread.status,
        thread.branch,
        thread.sessionId,
        thread.model,
        thread.createdAt,
        thread.updatedAt,
      );

    return thread;
  }

  renameThread(threadId: string, rawTitle: string): ThreadSummary {
    const title = rawTitle.trim();
    if (!title) {
      throw new Error("线程标题不能为空");
    }
    const existing = this.getThread(threadId);
    if (!existing) {
      throw new Error(`线程不存在: ${threadId}`);
    }

    const now = new Date().toISOString();
    this.db
      .query("UPDATE threads SET title = ?, updated_at = ? WHERE id = ?")
      .run(title, now, threadId);

    return { ...existing, title, updatedAt: now };
  }

  /** 选择由谁来做。有消息后就固定，因为另一个 agent 不知道前面聊过什么 */
  setThreadProvider(threadId: string, provider: AgentProvider): ThreadSummary {
    const existing = this.getThread(threadId);
    if (!existing) {
      throw new Error(`线程不存在: ${threadId}`);
    }
    if (this.listMessages(threadId).length > 0) {
      throw new Error("对话开始后不能更换 agent，请新建一个对话");
    }
    this.db.query("UPDATE threads SET provider = ? WHERE id = ?").run(provider, threadId);
    return { ...existing, provider };
  }

  /** 记下这个对话的权限模式，从下一句话起生效 */
  setThreadPermissionMode(threadId: string, permissionMode: PermissionMode): ThreadSummary {
    if (!PERMISSION_MODES.includes(permissionMode)) {
      throw new Error(`不支持的权限模式: ${String(permissionMode)}`);
    }
    const existing = this.getThread(threadId);
    if (!existing) {
      throw new Error(`线程不存在: ${threadId}`);
    }
    this.db
      .query("UPDATE threads SET permission_mode = ? WHERE id = ?")
      .run(permissionMode, threadId);
    return { ...existing, permissionMode };
  }

  updateThreadRuntime(
    threadId: string,
    patch: {
      status?: ThreadStatus;
      sessionId?: string | null;
      model?: string | null;
    },
  ): ThreadSummary {
    const existing = this.getThread(threadId);
    if (!existing) {
      throw new Error(`线程不存在: ${threadId}`);
    }

    const next: ThreadSummary = {
      ...existing,
      status: patch.status ?? existing.status,
      sessionId:
        patch.sessionId !== undefined ? patch.sessionId : existing.sessionId,
      model: patch.model !== undefined ? patch.model : existing.model,
      updatedAt: new Date().toISOString(),
    };

    this.db
      .query(
        `UPDATE threads
         SET status = ?, session_id = ?, model = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(next.status, next.sessionId, next.model, next.updatedAt, threadId);

    return next;
  }

  deleteThread(threadId: string): boolean {
    const result = this.db
      .query("DELETE FROM threads WHERE id = ?")
      .run(threadId);
    return result.changes > 0;
  }

  listMessages(threadId: string): ThreadMessage[] {
    const rows = this.db
      .query<MessageRow, [string]>(
        `SELECT id, thread_id, role, content, blocks_json, meta_json, created_at
         FROM messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC`,
      )
      .all(threadId);
    return rows.map(mapMessage);
  }

  appendMessage(
    threadId: string,
    role: MessageRole,
    rawContent: string,
    options?: {
      id?: string;
      blocks?: MessageBlock[];
      meta?: MessageMeta;
    },
  ): { message: ThreadMessage; thread: ThreadSummary } {
    const content = rawContent.trim();
    const hasBlocks = Boolean(options?.blocks && options.blocks.length > 0);
    if (!content && !hasBlocks) {
      throw new Error("消息内容不能为空");
    }

    const tx = this.db.transaction(() => {
      const thread = this.getThread(threadId);
      if (!thread) {
        throw new Error(`线程不存在: ${threadId}`);
      }

      const now = new Date().toISOString();
      const message: ThreadMessage = {
        id: options?.id ?? randomUUID(),
        threadId,
        role,
        content,
        blocks: options?.blocks,
        meta: options?.meta,
        createdAt: now,
      };

      this.db
        .query(
          `INSERT INTO messages (id, thread_id, role, content, blocks_json, meta_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.threadId,
          message.role,
          message.content,
          message.blocks ? JSON.stringify(message.blocks) : null,
          message.meta ? JSON.stringify(message.meta) : null,
          message.createdAt,
        );

      const nextTitle =
        role === "user" && thread.title === DEFAULT_THREAD_TITLE
          ? deriveThreadTitle(content)
          : thread.title;

      this.db
        .query("UPDATE threads SET title = ?, updated_at = ? WHERE id = ?")
        .run(nextTitle, now, threadId);

      const updatedThread: ThreadSummary = {
        ...thread,
        title: nextTitle,
        updatedAt: now,
      };

      return { message, thread: updatedThread };
    });

    return tx();
  }
}
