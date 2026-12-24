import { z } from "zod";
import { POLL_EVERY_MINUTES } from "./dispatch";

/** Which UTC minutes run reconcile's periodic steps. The cron tick names its minute, so both sides agree on it. */
export const RECONCILE_CADENCE = { sweepEveryMinutes: 10, pruneEveryMinutes: 60, retentionMinute: 2, pollEveryMinutes: POLL_EVERY_MINUTES } as const;

export const PERIODIC_STEPS = ["sweep", "prune", "poll", "retention"] as const;
export type PeriodicStep = (typeof PERIODIC_STEPS)[number];

const every = (at: Date, minutes: number, offset = 0) => Math.floor(at.getTime() / 60_000) % minutes === offset;

export function periodicSteps(at: Date): Record<PeriodicStep, boolean> {
  return {
    sweep: every(at, RECONCILE_CADENCE.sweepEveryMinutes),
    prune: every(at, RECONCILE_CADENCE.pruneEveryMinutes),
    poll: every(at, RECONCILE_CADENCE.pollEveryMinutes),
    retention: every(at, 60, RECONCILE_CADENCE.retentionMinute),
  };
}

/** What the cron reads each minute to decide whether reconcile has anything to do. */
export interface GateReading {
  /** The earliest wake of any job; settled wakes have none. */
  nextWakeAt: Date | null;
  /** The minute reconcile last recorded a tick for. */
  tickAt: Date | null;
  /**
   * Only reconcile plans Slack notices, and some of that work is timed with no event behind it (a pending press, a stale
   * posting lease, an inbox item that ages), so a connected Slack keeps reconcile on every minute.
   */
  slackConnected: boolean;
}

export const GATE_REASONS = ["first_tick", "overdue", "wake_due", ...PERIODIC_STEPS, "slack"] as const;
export type GateReason = (typeof GATE_REASONS)[number];

export const CronReading = z.object({ started: z.boolean(), reasons: z.array(z.enum(GATE_REASONS)) });
export type CronReading = z.infer<typeof CronReading>;

/**
 * Why the cron tick at `now` starts reconcile; empty when nothing is due, and the minute starts no run. A tick older than
 * the sweep cadence starts one anyway, so a start the cron missed is made up within a minute.
 */
export function reconcileDue(r: GateReading, now: Date): GateReason[] {
  const reasons: GateReason[] = [];
  if (!r.tickAt) reasons.push("first_tick");
  else if (now.getTime() - r.tickAt.getTime() > RECONCILE_CADENCE.sweepEveryMinutes * 60_000) reasons.push("overdue");
  if (r.nextWakeAt && r.nextWakeAt.getTime() <= now.getTime()) reasons.push("wake_due");
  const periodic = periodicSteps(now);
  reasons.push(...PERIODIC_STEPS.filter((step) => periodic[step]));
  if (r.slackConnected) reasons.push("slack");
  return reasons;
}
