import { describe, expect, test } from "@factory/testing/test";
import { type GateReading, periodicSteps, RECONCILE_CADENCE, reconcileDue } from "./reconcile-gate";

const minute = (m: number) => new Date(Date.UTC(2026, 11, 14, 10, 0) + m * 60_000);
const QUIET: GateReading = { nextWakeAt: null, tickAt: minute(0), slackConnected: false };

describe("reconcileDue", () => {
  test("a quiet minute with no wake due, no periodic step and no Slack starts nothing", () => {
    expect(reconcileDue(QUIET, minute(1))).toEqual([]);
    expect(reconcileDue({ ...QUIET, nextWakeAt: minute(60) }, minute(3)), "a wake in the future is not due").toEqual([]);
  });

  test("a due wake starts reconcile in the minute it falls due", () => {
    expect(reconcileDue({ ...QUIET, nextWakeAt: minute(3) }, new Date(minute(3).getTime() + 200))).toEqual(["wake_due"]);
  });

  test("the sweep, prune, poll and retention minutes start reconcile on their cadence", () => {
    expect(reconcileDue({ ...QUIET, tickAt: minute(-1) }, minute(0))).toEqual(["sweep", "prune", "poll"]);
    expect(reconcileDue({ ...QUIET, tickAt: minute(4) }, minute(5))).toEqual(["poll"]);
    expect(reconcileDue(QUIET, minute(RECONCILE_CADENCE.retentionMinute))).toEqual(["retention"]);
    const startsInADay = Array.from({ length: 1440 }, (_, m) => reconcileDue({ ...QUIET, tickAt: minute(m - 1) }, minute(m)).length > 0).filter(Boolean).length;
    expect(startsInADay, "an idle factory starts reconcile 288 + 24 times a day").toBe(312);
  });

  test("a first tick, or a tick older than the sweep cadence, starts reconcile whatever the minute", () => {
    expect(reconcileDue({ ...QUIET, tickAt: null }, minute(1))).toEqual(["first_tick"]);
    expect(reconcileDue({ ...QUIET, tickAt: minute(-10) }, minute(1))).toEqual(["overdue"]);
  });

  test("with Slack connected, reconcile starts every minute as before, since timed Slack work writes no event", () => {
    const starts = Array.from({ length: 1440 }, (_, m) => reconcileDue({ ...QUIET, slackConnected: true, tickAt: minute(m - 1) }, minute(m))).filter((r) => r.includes("slack")).length;
    expect(starts, "a Slack factory keeps today's cadence; only a factory without Slack saves runs").toBe(1440);
  });

  test("periodicSteps names the same minutes reconcile runs its steps on", () => {
    expect(periodicSteps(minute(0))).toEqual({ sweep: true, prune: true, poll: true, retention: false });
    expect(periodicSteps(minute(2))).toEqual({ sweep: false, prune: false, poll: false, retention: true });
  });
});
