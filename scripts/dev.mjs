import { existsSync } from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const SERVER_HEALTH_URL = "http://127.0.0.1:4310/api/health";
const WEB_URL = "http://127.0.0.1:5173";

const children = [];
let shuttingDown = false;

/**
 * 清理 ELECTRON_RUN_AS_NODE：
 * 如果在 Electron 宿主（如 T3 Code / VS Code）的内置终端运行，
 * 继承该环境变量会导致 Electron 退化为无界面的纯 Node 模式。
 */
function buildCleanEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/**
 * 防御 Node 26 下 Electron postinstall 解压不完整的问题：
 * 如果缺少 path.txt，自动改用 bun 补跑 Electron install.js。
 */
function ensureElectronBinary() {
  const electronDir = path.resolve("apps/desktop/node_modules/electron");
  const pathTxt = path.join(electronDir, "path.txt");
  if (existsSync(pathTxt)) return;

  console.log("[dev] 检测到 Electron 二进制未就绪，使用 Bun 自动修复安装...");
  const result = spawnSync("bun", [path.join(electronDir, "install.js")], {
    stdio: "inherit",
    env: buildCleanEnv(),
  });
  if (result.status !== 0 || !existsSync(pathTxt)) {
    throw new Error("Electron 二进制修复失败");
  }
}

function startProcess(label, command, args) {
  const child = spawn(command, args, {
    stdio: "inherit",
    env: buildCleanEnv(),
    // 在 macOS/Linux 上创建独立进程组，退出时能连同子进程（如 vite / bun --watch）一起清理干净
    detached: process.platform !== "win32",
  });
  children.push(child);
  child.on("exit", (code, signal) => {
    if (!shuttingDown) {
      console.log(`[dev] ${label} exited (code=${code}, signal=${signal})`);
    }
  });
  return child;
}

async function waitForUrl(url, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        console.log(`[dev] ${label} ready: ${url}`);
        return;
      }
    } catch {
      // 尚未启动，继续等待
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} 在 ${timeoutMs}ms 内未就绪 (${url})`);
}

function cleanup() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.pid) continue;
    try {
      if (process.platform !== "win32") {
        // 负数 PID 表示向整个进程组发送信号
        process.kill(-child.pid, "SIGTERM");
      } else if (!child.killed) {
        child.kill("SIGTERM");
      }
    } catch {
      // 进程已退出，忽略即可
    }
  }
}

process.on("SIGINT", () => {
  cleanup();
  process.exit(0);
});

process.on("SIGTERM", () => {
  cleanup();
  process.exit(0);
});

async function main() {
  ensureElectronBinary();

  console.log("[dev] 启动本地编排服务 (apps/server) 和前端开发服务器 (apps/web)...");
  startProcess("server", "bun", ["run", "dev:server"]);
  startProcess("web", "bun", ["run", "dev:web"]);

  await Promise.all([
    waitForUrl(SERVER_HEALTH_URL, "Local Server"),
    waitForUrl(WEB_URL, "Web UI"),
  ]);

  console.log("[dev] 启动 Electron 桌面端 (apps/desktop)...");
  const desktop = startProcess("desktop", "bun", ["run", "dev:desktop"]);
  desktop.on("exit", (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error("[dev] 启动失败:", err);
  cleanup();
  process.exit(1);
});
