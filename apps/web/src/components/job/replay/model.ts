import type { TurnOutcome } from "@factory/core";
import { type AttemptTrace, type MarkKind, startsGroup, type StretchFact } from "../../../live/attempt-trace";
import { MAIN_PATH, type PathStage, pathStageAfter, type TimelineItem } from "../../../live/timeline";

export type { PathStage };

const time = (iso: string) => Date.parse(iso);

/** One row of the activity log. Entries at one main-path stage in one turn form a group, which the first of them heads. */
export interface Entry {
  item: TimelineItem;
  stage: PathStage;
  heads: boolean;
  /** Milliseconds since the group began. */
  offset: number;
  /** The group's length in milliseconds: the scale of a tool's waterfall. */
  span: number;
  /** How long a finished tool call took. */
  ms: number | null;
}

const endOf = (item: TimelineItem, now: number): number => (item.kind === "tool" ? (item.endedAt ? time(item.endedAt) : now) : time(item.at));

/**
 * `windowStage` is the main-path stage the first row started from, which the fold walks through every row its window
 * dropped. `stretches` are the attempt's folded group starts, so a first group the window cut still counts from where it began.
 */
export function entriesOf(items: readonly TimelineItem[], now: number, windowStage: PathStage, stretches: readonly StretchFact[] = []): Entry[] {
  const entries: Entry[] = [];
  let stage = windowStage;
  let start = 0;
  let head = 0;
  items.forEach((item, i) => {
    const next = pathStageAfter(stage, item);
    const heads = i === 0 || startsGroup(stage, next, item);
    stage = next;
    if (heads) {
      // `stretches` cover only the current attempt, so a group cut inside an earlier one finds none and starts at its first loaded row.
      const cut = i === 0 && !startsGroup(windowStage, next, item) ? stretches.findLast((s) => time(s.at) <= time(item.at)) : undefined;
      start = cut?.stage === next ? time(cut.at) : time(item.at);
      head = entries.length;
    }
    const ms = item.kind === "tool" && item.endedAt ? Math.max(time(item.endedAt) - time(item.at), 0) : null;
    entries.push({ item, stage, heads, offset: time(item.at) - start, span: 0, ms });
    const span = Math.max(endOf(item, now) - start, 1);
    for (let g = head; g < entries.length; g++) entries[g]!.span = Math.max(entries[g]!.span, span);
  });
  return entries;
}

/** A turn from its request to its end, or to now while it runs. */
export interface TurnSpan {
  n: number;
  start: number;
  end: number;
  live: boolean;
  outcome: TurnOutcome | null;
}

export const turnSpansOf = (trace: AttemptTrace, now: number): TurnSpan[] =>
  trace.turns.map((t) => ({ n: t.n, start: time(t.start), end: t.end === null ? now : time(t.end), live: t.end === null, outcome: t.outcome }));

/** Milliseconds of [from, to] that a turn covered: how long the agent worked in that window. */
const turnTime = (spans: readonly TurnSpan[], from: number, to: number) => spans.reduce((ms, s) => ms + Math.max(0, Math.min(to, s.end) - Math.max(from, s.start)), 0);

/** A stretch at one stage, from its start to the next stretch's, or to now for the last one. */
interface Segment {
  stage: PathStage;
  from: number;
  to: number;
}

const segmentsOf = (trace: AttemptTrace, now: number): Segment[] =>
  trace.stretches.map((s, i) => ({ stage: s.stage, from: time(s.at), to: trace.stretches[i + 1] ? time(trace.stretches[i + 1]!.at) : now }));

/**
 * `revisit`: a stage after the current one that the attempt already worked in, as after a send-back or a resumed turn
 * that reports an earlier stage again. It keeps its work and counts as progress.
 */
export type StepStatus = "done" | "skipped" | "running" | "waiting" | "stopped" | "failed" | "revisit" | "pending";

/** Why the job is halted at its current stage, if it is. */
export type Halt = "waiting" | "stopped" | "failed" | null;

export interface PlanStep {
  stage: PathStage;
  status: StepStatus;
  tools: number;
  /** Turn time spent at this stage. */
  ms: number;
  /** The tool call the agent is in at the current stage. */
  calling: string | null;
}

/** Steps that need nothing more from this attempt: what the Plan's count and bar measure, out of every step. */
export const settledStep = (s: PlanStep) => s.status === "done" || s.status === "skipped" || s.status === "revisit";

/**
 * The main path as the attempt walked it, all from facts folded over every row, so the window never changes it.
 * The current step is the stage the job stands on: a send-back makes the stage it returned to current again. Stages
 * before it that the attempt never entered are skipped, not done, and so are those of a merged job.
 */
export function planOf(merged: boolean, halt: Halt, path: readonly PathStage[], trace: AttemptTrace, now: number): PlanStep[] {
  const at = MAIN_PATH.indexOf(path.at(-1) ?? "queued");
  const spans = turnSpansOf(trace, now);
  const segments = segmentsOf(trace, now);
  return MAIN_PATH.map((s, i) => {
    const ms = segments.filter((g) => g.stage === s).reduce((total, g) => total + turnTime(spans, g.from, g.to), 0);
    const tools = trace.tools[s] ?? 0;
    const status: StepStatus = merged
      ? s === "merged" || path.includes(s)
        ? "done"
        : "skipped"
      : i < at
        ? path.includes(s)
          ? "done"
          : "skipped"
        : i > at
          ? path.includes(s) && (tools > 0 || ms > 0)
            ? "revisit"
            : "pending"
          : (halt ?? "running");
    return { stage: s, status, tools, ms, calling: trace.calling.findLast((c) => c.stage === s)?.title ?? null };
  });
}

/** Queued as the trace and the Plan show it once a turn worked there: the agent starting, before its first stage report. */
export const STARTING = "Starting";

/** A turn's stretch at one stage on the trace, placed in 0..1 of its width. */
export interface TraceBar {
  key: string;
  stage: PathStage;
  turn: number;
  from: number;
  to: number;
  ms: number;
  live: boolean;
}

export interface TraceMark {
  key: string;
  at: number;
  kind: MarkKind;
  title: string;
}

export interface Trace {
  bars: TraceBar[];
  marks: TraceMark[];
  /** Turn time in the attempt. */
  ms: number;
  turns: number;
  live: boolean;
  /** Where now sits while a turn runs, short of the end so the trace shows room ahead. */
  head: number | null;
}

/** How much of the trace a running turn leaves ahead of now. */
const HEADROOM = 1.25;

/** The share of the trace each idle gap between turns takes, so a day of waiting reads as a break, not as the whole bar. */
const GAP_SHARE = 0.04;

/**
 * The attempt on one axis: turn time runs to scale and each idle stretch between turns shrinks to a fixed gap,
 * so the trace shows where the agent worked and where it waited.
 */
export function traceOf(trace: AttemptTrace, now: number): Trace {
  const spans = turnSpansOf(trace, now).sort((a, b) => a.start - b.start);
  const ms = spans.reduce((total, s) => total + (s.end - s.start), 0);
  const first = trace.stretches[0] ? time(trace.stretches[0].at) : now;
  const last = Math.max(first, trace.lastAt ? time(trace.lastAt) : first);
  const gap = Math.max(ms * GAP_SHARE, 1);
  const leading = spans.length > 0 && first < spans[0]!.start;
  const trailing = spans.length > 0 && last > spans.at(-1)!.end;
  const gaps = Math.max(spans.length - 1, 0) + (leading ? 1 : 0) + (trailing ? 1 : 0);
  const live = spans.some((s) => s.live);
  const length = (ms + gap * gaps || 1) * (live ? HEADROOM : 1);
  const x = (t: number): number => {
    let pos = leading ? gap : 0;
    if (spans.length === 0) return last > first ? (t - first) / (last - first) : 0;
    if (t < spans[0]!.start) return leading ? (gap * (t - first)) / Math.max(spans[0]!.start - first, 1) / length : 0;
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i]!;
      if (t <= s.end) return (pos + Math.max(t - s.start, 0)) / length;
      pos += s.end - s.start;
      const next = spans[i + 1];
      const until = next ? next.start : last;
      if (t < until || !next) return Math.min((pos + (gap * (t - s.end)) / Math.max(until - s.end, 1)) / length, 1);
      pos += gap;
    }
    return 1;
  };
  const bars = segmentsOf(trace, now).flatMap((g) =>
    spans
      .filter((s) => Math.min(g.to, s.end) > Math.max(g.from, s.start))
      .map((s) => {
        const from = Math.max(g.from, s.start);
        const to = Math.min(g.to, s.end);
        return { key: `${s.n}:${g.stage}:${from}`, stage: g.stage, turn: s.n, from: x(from), to: x(to), ms: to - from, live: s.live && to === s.end };
      }),
  );
  const marks = trace.marks.map((m) => ({ key: m.key, at: x(time(m.at)), kind: m.kind, title: m.title }));
  return { bars, marks, ms, turns: spans.length, live, head: live ? x(now) : null };
}
