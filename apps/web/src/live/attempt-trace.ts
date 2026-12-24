import type { TurnId, TurnOutcome } from "@factory/core";
import { turnEndLine } from "./format";
import type { PathStage, TimelineItem } from "./timeline";

/** A turn of the attempt from its request to its end. */
export interface TurnFact {
  turn: TurnId;
  n: number;
  start: string;
  end: string | null;
  outcome: TurnOutcome | null;
}

/** Where a stretch at one main-path stage begins: a stage move, a new turn, or the attempt's start. */
export interface StretchFact {
  stage: PathStage;
  at: string;
}

/** One legend entry each. A person's actions share one kind, and so do the turn ends that are no failure. */
export type MarkKind = "people" | "question" | "report" | "pr_opened" | "no_pr" | "turn_ended" | "failed" | "merged";

export interface MarkFact {
  key: string;
  at: string;
  kind: MarkKind;
  /** The mark's own hover text, such as "Taken over" or "Turn 1 ended: interrupted". */
  title: string;
}

/** A tool call the agent is in. */
export interface CallFact {
  key: string;
  title: string;
  stage: PathStage;
}

/**
 * What the Plan and the trace read about the current attempt, folded over every row, loaded or not, so a long job's
 * window and Show earlier never change them.
 */
export interface AttemptTrace {
  turns: TurnFact[];
  stretches: StretchFact[];
  /** Tool calls per main-path stage. */
  tools: Partial<Record<PathStage, number>>;
  calling: CallFact[];
  marks: MarkFact[];
  /** The newest row of the attempt. */
  lastAt: string | null;
}

export const EMPTY_TRACE: AttemptTrace = { turns: [], stretches: [], tools: {}, calling: [], marks: [], lastAt: null };

/**
 * A new group of rows begins at the attempt, at a stage move, and at each later turn's request, so a resumed job's rows
 * are timed from their own turn. The first turn's request stays in the attempt's opening group with the claim.
 */
export const startsGroup = (before: PathStage, after: PathStage, item: TimelineItem): boolean =>
  item.kind === "attempt" || before !== after || (item.kind === "turn" && item.mark.phase === "requested" && item.n > 1);

const callKey = (turn: TurnId, callId: string) => `${turn}:${callId}`;

function markOf(item: TimelineItem): Pick<MarkFact, "kind" | "title"> | null {
  switch (item.kind) {
    case "answer":
      return { kind: "people", title: "Answered" };
    case "control":
      return { kind: "people", title: item.control.kind === "steer" ? "Message" : item.control.kind === "interrupt" ? "Interrupt" : "Stop" };
    case "driver":
      return { kind: "people", title: item.driver === null ? "Handed back" : "Taken over" };
    case "pr_opened":
      return { kind: "pr_opened", title: `PR #${item.number} opened` };
    case "pr_failed":
      return { kind: "no_pr", title: "No PR" };
    case "stage":
      // A person's stop already shows as their Stop and the turn it ended.
      if (item.to === "failed") return item.cause === "stop" ? null : { kind: "failed", title: "Failed" };
      return item.to === "merged" ? { kind: "merged", title: "Merged" } : null;
    case "report":
      return item.report.stage === "waiting" ? { kind: "question", title: "Asked a question" } : { kind: "report", title: "Stage report" };
    case "turn":
      if (item.mark.phase !== "ended" || item.mark.outcome === "done") return null;
      return { kind: item.mark.outcome === "cancelled" || item.mark.outcome === "interrupted" ? "turn_ended" : "failed", title: turnEndLine(item.n, item.mark.text) };
    default:
      return null;
  }
}

/** The trace with one more row of the attempt. `before` and `after` are the main-path stage around the row. */
export function traceWith(trace: AttemptTrace, item: TimelineItem, before: PathStage, after: PathStage): AttemptTrace {
  const next: AttemptTrace = item.kind === "attempt" ? { ...EMPTY_TRACE } : { ...trace };
  next.lastAt = item.at;
  if (next.stretches.length === 0 || startsGroup(before, after, item)) next.stretches = [...next.stretches, { stage: after, at: item.at }];
  if (item.kind === "turn" && item.mark.phase === "requested") next.turns = [...next.turns, { turn: item.turn, n: item.n, start: item.at, end: null, outcome: null }];
  if (item.kind === "turn" && item.mark.phase === "ended") {
    const { outcome } = item.mark;
    next.turns = next.turns.map((t) => (t.turn === item.turn ? { ...t, end: item.at, outcome } : t));
    next.calling = next.calling.filter((c) => !c.key.startsWith(`${item.turn}:`));
  }
  if (item.kind === "tool") {
    next.tools = { ...next.tools, [after]: (next.tools[after] ?? 0) + 1 };
    if (item.status === "running") next.calling = [...next.calling, { key: callKey(item.turn, item.callId), title: item.title, stage: after }];
  }
  const mark = markOf(item);
  if (mark) next.marks = [...next.marks, { key: item.key, at: item.at, ...mark }];
  return next;
}

/** A tool call finished, whether or not its row is still loaded. */
export const traceCallEnded = (trace: AttemptTrace, turn: TurnId, callId: string): AttemptTrace => {
  const key = callKey(turn, callId);
  return trace.calling.some((c) => c.key === key) ? { ...trace, calling: trace.calling.filter((c) => c.key !== key) } : trace;
};
