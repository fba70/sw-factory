import type { TurnId } from "@factory/core";
import { prDispatched, prFailed, prOpened, prPushing } from "@factory/events";
import type { LogEvent } from "./read";

export type PrState = "none" | "in_flight" | "failed" | "opened";

/** prStateOf's fold over one turn's PR facts, kept on turns.pr_fold so the board reads it without the log. */
export interface PrFold {
  state: PrState;
  /** The reason of the failure that settled the turn, while `state` is failed. */
  failure: string | null;
  latest: { generation: number; runId: string } | null;
  /** Each run a keyed pr.failed named, with its reason. */
  failedRuns: Record<string, string>;
  dispatchedRuns: string[];
}

export const NO_PR_FOLD: PrFold = { state: "none", failure: null, latest: null, failedRuns: {}, dispatchedRuns: [] };

/**
 * openPr starts before its pr.dispatched is recorded, so a fast run's pr.failed can precede it in the stream.
 * A failure belongs to the dispatch whose run id its key carries (pr-failed:<turn>:<run>:<reason>); one from a run
 * not yet dispatched settles the newer run it came from.
 */
export function prFoldWith(fold: PrFold, fact: Pick<LogEvent, "type" | "payload" | "idempotencyKey">, turn: TurnId): PrFold {
  if (fold.state === "opened") return fold;
  if (fact.type === prOpened.type && prOpened.payload.parse(fact.payload).turn_id === turn) return { ...fold, state: "opened", failure: null };
  if (fact.type === prPushing.type && prPushing.payload.parse(fact.payload).turn_id === turn) return { ...fold, state: "in_flight", failure: null };
  if (fact.type === prFailed.type) {
    const { turn_id, reason } = prFailed.payload.parse(fact.payload);
    if (turn_id !== turn) return fold;
    const parts = fact.idempotencyKey?.split(":") ?? [];
    const run = parts.length === 4 ? parts[2] : undefined;
    const failedRuns = run ? { ...fold.failedRuns, [run]: reason } : fold.failedRuns;
    const settles = !run || run === fold.latest?.runId || !fold.dispatchedRuns.includes(run);
    return settles ? { ...fold, failedRuns, state: "failed", failure: reason } : { ...fold, failedRuns };
  }
  if (fact.type === prDispatched.type) {
    const { turn_id, generation = 1, run_id } = prDispatched.payload.parse(fact.payload);
    if (turn_id !== turn) return fold;
    const dispatchedRuns = fold.dispatchedRuns.includes(run_id) ? fold.dispatchedRuns : [...fold.dispatchedRuns, run_id];
    if (generation <= (fold.latest?.generation ?? 0)) return { ...fold, dispatchedRuns };
    const latest = { generation, runId: run_id };
    return Object.hasOwn(fold.failedRuns, run_id) ? { ...fold, dispatchedRuns, latest, state: "failed", failure: fold.failedRuns[run_id]! } : { ...fold, dispatchedRuns, latest, state: "in_flight", failure: null };
  }
  return fold;
}

const PR_FACTS = [prDispatched, prPushing, prFailed, prOpened] as const;

/** The turn a PR fact names, or null for any other fact. */
export function prTurnOf(fact: Pick<LogEvent, "type" | "payload">): TurnId | null {
  const spec = PR_FACTS.find((s) => s.type === fact.type);
  return spec ? spec.payload.parse(fact.payload).turn_id : null;
}
