import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { Readable } from "node:stream";
import type { AgentRunHandle } from "./types";

/** 取消后等待 agent 自行退出的时间，超时则强杀 */
const KILL_GRACE_MS = 2000;
/** agent 退出后，等待管道里剩余输出的时间 */
const DRAIN_MS = 300;

const MAX_TOOL_OUTPUT_CHARS = 16000;

export function truncateOutput(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（输出过长，已截断）`;
}

/**
 * 解除解析回调，继续读取但丢弃内容。
 * 不能直接关掉读端，否则留在后台的进程会写入失败而退出。
 */
function discardOutput(stream: Readable | null) {
  if (!stream || stream.destroyed) return;
  stream.removeAllListeners("data");
  stream.resume();
}

/**
 * 找出不在 rootPid 进程组里的后代，返回可以直接传给 process.kill 的目标。
 * codex 把每条命令放进单独的进程组，只结束它自己的组，命令会留在后台继续跑。
 */
function findDetachedDescendants(rootPid: number): number[] {
  const table = execFileSync("ps", ["-axo", "pid=,ppid=,pgid="], {
    encoding: "utf8",
    timeout: 1000,
    maxBuffer: 16 * 1024 * 1024,
  })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number) as [number, number, number]);

  const descendants = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of table) {
      if (descendants.has(ppid) && !descendants.has(pid)) {
        descendants.add(pid);
        grew = true;
      }
    }
  }

  const targets = new Set<number>();
  for (const [pid, , pgid] of table) {
    if (!descendants.has(pid) || pgid === rootPid) continue;
    // 组长也是后代时结束整个组，否则只结束这一个，避免误伤别人的进程
    targets.add(descendants.has(pgid) ? -pgid : pid);
  }
  return [...targets];
}

/**
 * 启动一个逐行输出 JSON 的 agent 命令行程序，并管理它的整个生命周期。
 * 取消时连同它启动的所有命令一起结束。
 */
export function spawnAgentProcess(options: {
  bin: string;
  args: string[];
  cwd: string;
  /** 写入标准输入的内容；不传则不提供标准输入 */
  stdin?: string;
  onEvent: (event: Record<string, unknown>) => void;
  onStderr?: (chunk: string) => void;
}): AgentRunHandle {
  // 清除可能干扰子进程运行的宿主环境变量
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CLAUDECODE;

  const isWindows = process.platform === "win32";
  const child: ChildProcess = spawn(options.bin, options.args, {
    cwd: options.cwd,
    env,
    stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    // 独立进程组：取消时能连同 agent 启动的工具进程一起结束
    detached: !isWindows,
  });

  let finished = false;
  let lines: readline.Interface | undefined;

  // agent 没读完就退出时会写入失败，退出原因由 done 报告
  child.stdin?.on("error", () => {});
  child.stdin?.end(options.stdin);

  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => options.onStderr?.(chunk));

  // 按行读取 stdout 的 NDJSON，天然处理 TCP/Pipe 拆包与粘包问题
  if (child.stdout) {
    lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        // 忽略非 JSON 日志行
        return;
      }
      options.onEvent(event);
    });
  }

  let cancelled = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let detachedTargets: number[] = [];

  const signalAll = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    if (isWindows) {
      child.kill(signal);
      return;
    }
    for (const target of [-child.pid, ...detachedTargets]) {
      try {
        process.kill(target, signal);
      } catch {
        // 进程已经不存在
      }
    }
  };

  const cancel = () => {
    // agent 自己退出后，后代可能还在，所以只看回合是否已收尾
    if (cancelled || finished) return;
    cancelled = true;
    if (child.pid && !isWindows) {
      // 先冻结再查找，避免查找期间它又启动新命令
      signalAll("SIGSTOP");
      try {
        detachedTargets = findDetachedDescendants(child.pid);
      } catch {
        // 查不到时至少结束它自己的进程组
      }
    }
    signalAll("SIGTERM");
    if (!isWindows) signalAll("SIGCONT");
    killTimer = setTimeout(() => signalAll("SIGKILL"), KILL_GRACE_MS);
  };

  const done = new Promise<{
    exitCode: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(killTimer);
      clearTimeout(drainTimer);
      // 只在取消时清理后代；正常结束的回合可能有意留下后台进程
      if (cancelled) {
        signalAll("SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
      } else {
        lines?.close();
        discardOutput(child.stdout);
        discardOutput(child.stderr);
      }
      resolve({ exitCode, signal });
    };

    child.once("error", (err) => {
      clearTimeout(killTimer);
      reject(err);
    });
    // close 要等所有继承管道的后代退出，可能永远不来，所以 exit 后限时等待
    child.once("exit", (exitCode, signal) => {
      drainTimer = setTimeout(() => finish(exitCode, signal), DRAIN_MS);
    });
    child.once("close", finish);
  });

  return { cancel, done };
}
