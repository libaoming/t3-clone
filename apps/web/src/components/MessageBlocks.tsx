import { useState } from "react";
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Terminal,
  Wrench,
} from "lucide-react";
import type { MessageBlock, ToolCallBlock } from "@t3-clone/shared";

function summarizeToolInput(name: string, input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as Record<string, unknown>;
  const candidate =
    obj.command ??
    obj.file_path ??
    obj.path ??
    obj.pattern ??
    obj.query ??
    obj.url ??
    obj.description;
  if (typeof candidate === "string" && candidate.trim()) {
    const clean = candidate.replace(/\s+/g, " ").trim();
    return clean.length > 72 ? `${clean.slice(0, 72)}…` : clean;
  }
  const keys = Object.keys(obj);
  if (keys.length === 0) return name === "Bash" ? "" : "";
  return keys.slice(0, 3).join(", ");
}

function ThinkingBlockView({
  text,
  streaming,
}: {
  text: string;
  streaming?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-400 transition hover:text-zinc-200"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        )}
        <Brain
          className={`h-3.5 w-3.5 shrink-0 ${
            streaming ? "animate-pulse text-amber-400" : "text-zinc-500"
          }`}
        />
        <span className="font-medium">
          {streaming ? "正在思考…" : "思考过程"}
        </span>
        <span className="ml-auto font-mono text-[10px] text-zinc-500">
          {text.length} chars
        </span>
      </button>

      {open && (
        <div className="border-t border-zinc-800/80 px-3 py-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-zinc-400">
          {text}
        </div>
      )}
    </div>
  );
}

function ToolCallCard({ block }: { block: ToolCallBlock }) {
  const [open, setOpen] = useState(false);
  const summary = summarizeToolInput(block.name, block.input);
  const isBash = block.name.toLowerCase().includes("bash");

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800/90 bg-zinc-950/80 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-zinc-900/80"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        )}

        {block.status === "running" ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
        ) : block.status === "error" || block.isError ? (
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        )}

        {isBash ? (
          <Terminal className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        ) : (
          <Wrench className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}

        <span className="font-mono font-semibold text-zinc-200">
          {block.name}
        </span>

        {summary && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-400">
            {summary}
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-2.5 border-t border-zinc-800/80 p-3 font-mono text-[11px]">
          <div>
            <div className="mb-1 text-[10px] uppercase tracking-wider text-zinc-500">
              Input
            </div>
            <pre className="max-h-56 overflow-auto rounded-md bg-zinc-900/90 p-2.5 text-zinc-300">
              {JSON.stringify(block.input, null, 2)}
            </pre>
          </div>

          {block.output !== undefined && (
            <div>
              <div className="mb-1 text-[10px] uppercase tracking-wider text-zinc-500">
                Output {block.isError ? "(error)" : ""}
              </div>
              <pre
                className={`max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md p-2.5 ${
                  block.isError
                    ? "bg-rose-950/40 text-rose-200"
                    : "bg-zinc-900/90 text-zinc-300"
                }`}
              >
                {block.output || "（空输出）"}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 轻量代码围栏拆分渲染：把 ```code``` 渲染成深色等宽代码块 */
function RichTextBlock({ text }: { text: string }) {
  const segments = text.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-zinc-100">
      {segments.map((segment, index) => {
        if (!segment) return null;
        if (segment.startsWith("```") && segment.endsWith("```")) {
          const inner = segment.slice(3, -3);
          const newlineIdx = inner.indexOf("\n");
          const lang =
            newlineIdx !== -1 ? inner.slice(0, newlineIdx).trim() : "";
          const code =
            newlineIdx !== -1 ? inner.slice(newlineIdx + 1) : inner;

          return (
            <div
              key={index}
              className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950"
            >
              {lang && (
                <div className="border-b border-zinc-800/80 bg-zinc-900/70 px-3 py-1 font-mono text-[10px] text-zinc-400">
                  {lang}
                </div>
              )}
              <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-zinc-200">
                <code>{code}</code>
              </pre>
            </div>
          );
        }

        return (
          <div key={index} className="whitespace-pre-wrap break-words">
            {segment}
          </div>
        );
      })}
    </div>
  );
}

export function MessageBlocks({
  blocks,
  streaming,
}: {
  blocks: MessageBlock[];
  streaming?: boolean;
}) {
  return (
    <div className="space-y-2.5">
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1;
        switch (block.type) {
          case "thinking":
            return (
              <ThinkingBlockView
                key={`thinking-${index}`}
                text={block.text}
                streaming={streaming && isLast}
              />
            );
          case "tool_call":
            return <ToolCallCard key={block.id} block={block} />;
          case "text":
            return <RichTextBlock key={`text-${index}`} text={block.text} />;
        }
      })}
    </div>
  );
}
