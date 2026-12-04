import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  MessageRole,
  ProjectSummary,
  ThreadMessage,
  ThreadStatus,
  ThreadSummary,
} from "@t3-clone/shared";

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  created_at: string;
}

interface ThreadRow {
  id: string;
  project_id: string;
  title: string;
  status: ThreadStatus;
  branch: string | null;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  thread_id: string;
  role: MessageRole;
  content: string;
  created_at: string;
}

const DEFAULT_THREAD_TITLE = "New Thread";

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
    title: row.title,
    status: row.status,
    branch: row.branch,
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
    createdAt: row.created_at,
  };
}

/** 轻量探测项目目录当前的 Git 分支名，非 Git 目录时安全返回 null */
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

/** 从首条用户消息自动提炼一个简洁的线程标题 */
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

    // WAL 模式允许读写并发，foreign_keys 开启外键级联删除（删项目时自动删其线程和消息）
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
        status TEXT NOT NULL DEFAULT 'idle',
        branch TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_threads_project_updated
        ON threads(project_id, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_messages_thread_created
        ON messages(thread_id, created_at ASC);
    `);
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
        "SELECT id, project_id, title, status, branch, created_at, updated_at FROM threads ORDER BY updated_at DESC",
      )
      .all();
    return rows.map(mapThread);
  }

  getThread(threadId: string): ThreadSummary | null {
    const row = this.db
      .query<ThreadRow, [string]>(
        "SELECT id, project_id, title, status, branch, created_at, updated_at FROM threads WHERE id = ?",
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
      title,
      status: "idle",
      branch,
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .query(
        `INSERT INTO threads (id, project_id, title, status, branch, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        thread.id,
        thread.projectId,
        thread.title,
        thread.status,
        thread.branch,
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

  deleteThread(threadId: string): boolean {
    const result = this.db
      .query("DELETE FROM threads WHERE id = ?")
      .run(threadId);
    return result.changes > 0;
  }

  listMessages(threadId: string): ThreadMessage[] {
    const rows = this.db
      .query<MessageRow, [string]>(
        "SELECT id, thread_id, role, content, created_at FROM messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(threadId);
    return rows.map(mapMessage);
  }

  /**
   * 写入一条消息并同步更新所属线程的 updatedAt（如果是默认标题且为用户首条消息，自动提炼标题）。
   * 整个过程包在 SQLite 事务中，保证原子性。
   */
  appendMessage(
    threadId: string,
    role: MessageRole,
    rawContent: string,
  ): { message: ThreadMessage; thread: ThreadSummary } {
    const content = rawContent.trim();
    if (!content) {
      throw new Error("消息内容不能为空");
    }

    const tx = this.db.transaction(() => {
      const thread = this.getThread(threadId);
      if (!thread) {
        throw new Error(`线程不存在: ${threadId}`);
      }

      const now = new Date().toISOString();
      const message: ThreadMessage = {
        id: randomUUID(),
        threadId,
        role,
        content,
        createdAt: now,
      };

      this.db
        .query(
          "INSERT INTO messages (id, thread_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          message.id,
          message.threadId,
          message.role,
          message.content,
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
