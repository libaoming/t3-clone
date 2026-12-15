<p align="center">
  <img src="assets/icon.svg" width="64" height="64" alt="T3 Clone Icon" />
</p>

<h1 align="center">T3 Clone</h1>

<p align="center">
  Building a desktop AI coding agent workbench inspired by <a href="https://t3.codes">T3 Code</a> from scratch — learning in public, one milestone at a time.
</p>

---

**[Daily updates / 更新日志](docs/log/README.md)** (in Chinese): what changed each day, linked to commits and issues.

## Architecture

```text
┌───────────────────────────────────────────────────────────┐
│  apps/desktop (Electron Shell)                            │
│  Native window, folder picker IPC, contextBridge preload  │
├───────────────────────────────────────────────────────────┤
│  apps/web (React 19 + Vite + Tailwind CSS v4)             │
│  3-pane workbench UI, live protocol inspector             │
├─────────────────────── WebSocket / HTTP ──────────────────┤
│  apps/server (Local Orchestrator Server)                  │
│  HTTP /api/health + WS /ws event stream + agent runtime   │
├───────────────────────────────────────────────────────────┤
│  packages/shared (TypeScript Protocol Contract)           │
│  Shared domain models, WS messages & DesktopBridge types  │
└───────────────────────────────────────────────────────────┘
```

## Build-in-Public Roadmap

- [x] **M1: Monorepo Skeleton & Desktop Shell** — Bun workspace (`shared` / `server` / `web` / `desktop`), HTTP + WebSocket local server, Electron secure preload bridge (`contextIsolation` + `sandbox`), native directory picker, and live protocol wire log.
- [x] **M2: Data Model & SQLite Persistence** — `projects` / `threads` / `messages` schema with `bun:sqlite` (WAL mode), sidebar project-thread navigation, and persistent chat workbench.
- [ ] **M3: Coding Agent Integration** _(code complete, end-to-end check in progress)_ — Normalized event stream adapter connected to local `claude` CLI (`stream-json`), streaming text & tool call cards, and turn cancellation.
- [ ] **M4: Git Worktree Isolation & Diff Panel** — Per-thread isolated `git worktree` creation, branch management, and live workspace diff review.
- [ ] **M5: Multi-Thread Concurrency & Approval State Machine** — Concurrent agent execution, thread lifecycle states, and human-in-the-loop tool approvals.
- [ ] **M6: Polish & Embedded Terminal** — Integrated PTY terminal, command palette shortcuts, session restore, and theming.

The full plan, covering the main features of Claude Code, Codex, T3 Code and Orca, is in [docs/ROADMAP.md](docs/ROADMAP.md). How a human and an AI agent build this together is in [docs/WORKFLOW.md](docs/WORKFLOW.md). Both are in Chinese.

## Getting Started

Requirements: [Bun](https://bun.sh) (`>= 1.3`)

```bash
bun install
bun run dev
```

This starts the local server (`http://127.0.0.1:4310`), Vite frontend (`http://127.0.0.1:5173`), and launches the Electron desktop app automatically.

### Useful Scripts

```bash
bun run typecheck   # Type-check all workspace packages
bun run test        # Run server tests (uses a fake Claude CLI)
bun run dev:server  # Run local HTTP + WebSocket server only
bun run dev:web     # Run Vite frontend only
bun run dev:desktop # Build & launch Electron shell
```

## Disclaimer

This is an unofficial learning project. It is not affiliated with or endorsed by T3 Tools, Inc., Anthropic, OpenAI, or the Orca team.
