"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { CSSProperties, ReactNode } from "react";
import { LocalTime } from "@/components/local-time";
import { cn } from "@/lib/utils";
import type { TimelineItem } from "../../../live/timeline";
import { formatDuration } from "../../../live/format";
import { commandOf, inputFields, unfenced } from "./agent-text";

type Tool = Extract<TimelineItem, { kind: "tool" }>;

const outline: CSSProperties = {
  filter:
    "drop-shadow(0 0 0.5px color-mix(in oklab, var(--color-foreground) 30%, transparent)) drop-shadow(0 1px 1.5px color-mix(in oklab, var(--color-foreground) 7%, transparent))",
};

const paper: CSSProperties = {
  mask: "linear-gradient(black, black) top / 100% calc(100% - 5px) no-repeat, conic-gradient(from -45deg at 50% 100%, black 90deg, transparent 0) bottom / 10px 5px repeat-x",
};

function Barcode({ seed }: { seed: string }) {
  let h = 2166136261;
  const bars: number[] = [];
  for (let i = 0; i < 44; i++) {
    h ^= seed.charCodeAt(i % seed.length) + i;
    h = Math.imul(h, 16777619) >>> 0;
    bars.push((h % 3) + 1);
  }
  return (
    <span aria-hidden className="flex h-6 items-stretch gap-[1.5px] opacity-80">
      {bars.map((w, i) => (
        <span className="bg-foreground" key={i} style={{ width: w }} />
      ))}
    </span>
  );
}

function Leader({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-baseline gap-2 text-muted-foreground", className)}>
      <span className="min-w-0 shrink truncate">{label}</span>
      <span aria-hidden className="min-w-4 flex-1 translate-y-[-3px] border-b border-dotted border-current/35" />
      <span className="max-w-[62%] shrink-0 truncate text-right text-foreground tabular-nums">{value}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] tracking-[0.14em] text-muted-foreground uppercase">{title}</span>
      {children}
    </div>
  );
}

function Printout({ children }: { children: string }) {
  return <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{children}</pre>;
}

/** A shell command as it ran, an object's fields one per line, or the input as it came. */
function Input({ tool }: { tool: Tool }) {
  if (tool.toolKind === "execute") return <Printout>{commandOf(tool.input)}</Printout>;
  const fields = inputFields(tool.input);
  if (!fields) return <Printout>{tool.input}</Printout>;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
      {fields.map((field) => (
        <div key={field.key} className="contents">
          <dt className="text-muted-foreground">{field.key}</dt>
          <dd className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

const Rule = ({ double }: { double?: boolean }) => <div aria-hidden className={cn("border-foreground/20", double ? "h-[3px] border-y" : "border-t border-dashed")} />;

/** devl's tool receipt as a tool call's details: what went in, the files it changed, what came out, and when. A failed call is stamped void. */
export function ToolReceipt({ tool, className }: { tool: Tool; className?: string }) {
  const reduce = useReducedMotion();
  const failed = tool.status === "failed";
  const ms = tool.endedAt ? Date.parse(tool.endedAt) - Date.parse(tool.at) : null;
  return (
    <div className={cn("relative w-full", className)} style={outline}>
      <div className="relative flex flex-col gap-2 bg-card pt-3 pr-4 pb-5 pl-4 font-mono text-xs text-card-foreground" style={paper}>
        {tool.input ? (
          <Section title={tool.toolKind === "execute" ? "Command" : "Input"}>
            <Input tool={tool} />
          </Section>
        ) : null}
        {tool.diffs.length > 0 ? (
          <>
            {tool.input ? <Rule /> : null}
            <Section title="Changed files">
              {tool.diffs.map((diff) => (
                <Leader
                  key={diff.path}
                  label={diff.path}
                  value={
                    <>
                      <span className={diff.added > 0 ? "text-success-foreground" : "text-muted-foreground"}>+{diff.added}</span> <span className={diff.removed > 0 ? "text-destructive-foreground" : "text-muted-foreground"}>−{diff.removed}</span>
                    </>
                  }
                />
              ))}
            </Section>
          </>
        ) : null}
        {tool.output ? (
          <>
            {tool.input || tool.diffs.length > 0 ? <Rule /> : null}
            <Section title={failed ? "Error" : "Output"}>
              <Printout>{unfenced(tool.output)}</Printout>
            </Section>
          </>
        ) : null}
        {!tool.input && !tool.output && tool.diffs.length === 0 ? <span className="text-muted-foreground">No input or output was recorded.</span> : null}
        <Rule />
        <div className="flex flex-col gap-1">
          <Leader label="Time" value={ms === null ? (tool.status === "running" ? "printing…" : "—") : formatDuration(ms)} />
          <Leader label="Status" value={<span className={cn(failed && "text-destructive-foreground")}>{tool.status}</span>} />
        </div>
        <div className="flex items-end justify-between gap-3 pt-1">
          <Barcode seed={tool.callId} />
          <span className="min-w-0 text-right text-muted-foreground">
            <span className="block truncate">{tool.callId}</span>
            <LocalTime iso={tool.at} className="block tabular-nums" />
          </span>
        </div>
        <Rule double />
        <AnimatePresence>
          {failed && (
            <motion.span
              animate={{ opacity: 1, scale: 1, rotate: -12 }}
              aria-hidden
              className="pointer-events-none absolute top-3 right-6 rounded-md border-2 border-destructive/75 px-2 py-0.5 pl-[calc(--spacing(2)+0.24em)] text-base font-bold tracking-[0.24em] text-destructive-foreground/90"
              exit={{ opacity: 0, scale: 1.04, transition: { duration: 0.15 } }}
              initial={reduce ? { opacity: 0, scale: 1, rotate: -12 } : { opacity: 0, scale: 1.5, rotate: -18 }}
              transition={reduce ? { duration: 0.15 } : { type: "spring", stiffness: 700, damping: 32 }}
            >
              VOID
            </motion.span>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
