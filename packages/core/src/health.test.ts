import { describe, expect, test } from "@factory/testing/test";
import { HEALTH, type HealthReadings, healthOf, stepFailure, streakOf, tickSteps, worstLevel } from "./health";

const NOW = new Date("2026-12-08T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const HEALTHY: HealthReadings = {
  sources: [{ source: "github", last: { at: ago(60_000), event: "issues.labeled", verdict: "filing 7" }, lastDay: 4 }],
  hook: "here",
  connections: [{ provider: "codex", method: "api_key", updatedAt: ago(86_400_000), login: null }],
  gatewayKey: true,
  tick: { at: ago(30_000), steps: [{ name: "kicks", state: "ran" }, { name: "sweep", state: "skipped" }] },
  cron: null,
  sweep: { at: ago(5 * 60_000), reading: { listed: 3, swept: {} } },
  image: "factory-agent:test",
  warm: [{ repo: "acme/web", ready: true, newest: "ready", state: "ready" }],
};

const levels = (readings: HealthReadings) => Object.fromEntries(Object.entries(healthOf(readings, NOW)).map(([section, health]) => [section, health.level]));

describe("healthOf", () => {
  test("a factory that ticks, sweeps, has a key and an agent image is ok everywhere, with no reasons", () => {
    const health = healthOf(HEALTHY, NOW);
    expect(levels(HEALTHY)).toEqual({ sources: "ok", connections: "ok", sandboxes: "ok", reconcile: "ok", snapshots: "ok" });
    expect(Object.values(health).flatMap((section) => section.reasons)).toEqual([]);
  });

  test("a tick older than 3 minutes and a sweep older than 25 minutes warn, and exactly at the threshold do not", () => {
    expect(levels({ ...HEALTHY, tick: { at: ago(HEALTH.tickStaleMs), steps: [] } }).reconcile).toBe("ok");
    const stale = { ...HEALTHY, tick: { at: ago(HEALTH.tickStaleMs + 1), steps: [] }, sweep: { ...HEALTHY.sweep!, at: ago(HEALTH.sweepStaleMs + 60_000) } };
    expect(healthOf(stale, NOW).reconcile).toEqual({ level: "warn", reasons: ["The last tick was 3 minutes ago.", "The last sweep was 26 minutes ago."] });
  });

  test("a tick older than 15 minutes is an error that points at the cron job, and exactly at 15 minutes it only warns", () => {
    expect(levels({ ...HEALTHY, tick: { at: ago(HEALTH.tickDeadMs), steps: [] } }).reconcile).toBe("warn");
    expect(healthOf({ ...HEALTHY, tick: { at: ago(3 * 3_600_000), steps: [] } }, NOW).reconcile).toEqual({
      level: "error",
      reasons: ["Reconcile has not ticked for 180 minutes. Check the /api/cron/tick cron job in the deployment."],
    });
  });

  test("while the cron runs each minute, reconcile may rest up to the sweep cadence before its tick counts as stale", () => {
    const resting = { ...HEALTHY, cron: { at: ago(30_000) }, tick: { at: ago(10 * 60_000 + HEALTH.tickStaleMs), steps: [] } };
    expect(levels(resting).reconcile).toBe("ok");
    expect(healthOf({ ...resting, tick: { at: ago(10 * 60_000 + HEALTH.tickStaleMs + 60_000), steps: [] } }, NOW).reconcile).toEqual({ level: "warn", reasons: ["The last tick was 14 minutes ago."] });
    expect(healthOf({ ...resting, cron: { at: ago(HEALTH.tickStaleMs + 60_000) } }, NOW).reconcile).toEqual({ level: "warn", reasons: ["The /api/cron/tick cron job last ran 4 minutes ago."] });
    expect(healthOf({ ...resting, cron: { at: ago(HEALTH.tickDeadMs + 60_000) } }, NOW).reconcile.level).toBe("error");
  });

  test("a factory whose reconcile never ticked is an error, a step's first failure warns with its kind and no message, and a repeated failure is an error", () => {
    expect(healthOf({ ...HEALTHY, tick: null }, NOW).reconcile.level).toBe("error");
    const lastAt = ago(0).toISOString();
    const failing = (since: Date) => ({ ...HEALTHY, tick: { at: ago(0), steps: [{ name: "sweep", state: "failed" as const, failure: { kind: "DrizzleQueryError", message: "Failed query: select secret", since: since.toISOString(), lastAt } }] } });
    expect(healthOf(failing(ago(0)), NOW).reconcile).toEqual({ level: "warn", reasons: ["The sweep step failed (DrizzleQueryError)."] });
    expect(healthOf(failing(ago(10 * 60_000)), NOW).reconcile).toEqual({ level: "error", reasons: ["The sweep step has failed on every run for 10 minutes (DrizzleQueryError)."] });
  });

  test("a step that runs every 10 minutes keeps its failure through the minutes it skips", () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 12, minute));
    const failed = { kind: "Error", error: "sandbox API 500" };
    const reconcileAt = (minute: number, steps: ReturnType<typeof tickSteps>) => healthOf({ ...HEALTHY, tick: { at: at(minute), steps }, sweep: { ...HEALTHY.sweep!, at: at(minute) } }, at(minute)).reconcile;
    const first = tickSteps({ sweep: failed }, [], at(0));
    const afterFirst = tickSteps({ sweep: "not_this_minute" }, first, at(5));
    const second = tickSteps({ sweep: failed }, afterFirst, at(10));
    const afterSecond = tickSteps({ sweep: "not_this_minute" }, second, at(15));
    expect(reconcileAt(5, afterFirst)).toEqual({ level: "warn", reasons: ["The sweep step failed (Error)."] });
    expect(reconcileAt(15, afterSecond)).toEqual({ level: "error", reasons: ["The sweep step has failed on every run for 10 minutes (Error)."] });
    expect(reconcileAt(25, tickSteps({ sweep: "not_this_minute" }, tickSteps({ sweep: { listed: 0 } }, afterSecond, at(20)), at(25))).level, "a run that succeeds ends the streak").toBe("ok");
  });

  test("a missing sandbox count warns, and an old one says it may be out of date", () => {
    expect(levels({ ...HEALTHY, sweep: null }).sandboxes).toBe("warn");
    const old = { ...HEALTHY, sweep: { ...HEALTHY.sweep!, at: ago(HEALTH.sweepStaleMs + 60_000) } };
    expect(healthOf(old, NOW).sandboxes).toEqual({ level: "warn", reasons: ["The count is 26 minutes old, so it may be out of date."] });
  });

  test("a webhook pointed elsewhere or missing is an error, an unreadable one warns, and a member's unread hook judges deliveries only", () => {
    expect(["here", "no_app", "elsewhere", "missing", "unknown"].map((hook) => levels({ ...HEALTHY, hook: hook as HealthReadings["hook"] }).sources)).toEqual(["ok", "error", "error", "error", "warn"]);
    expect(levels({ ...HEALTHY, hook: "not_asked" }).sources).toBe("ok");
    expect(healthOf({ ...HEALTHY, hook: "not_asked", sources: [{ source: "github", last: null, lastDay: 0 }] }, NOW).sources).toEqual({ level: "warn", reasons: ["GitHub has delivered nothing yet."] });
  });

  test("a quiet day is not a problem: a GitHub delivery older than 24 hours is still ok", () => {
    expect(levels({ ...HEALTHY, sources: [{ source: "github", last: { at: ago(3 * 86_400_000), event: "push", verdict: "no job" }, lastDay: 0 }] }).sources).toBe("ok");
  });

  test("no connection and no gateway key is an error; either one alone is ok", () => {
    expect(levels({ ...HEALTHY, connections: [], gatewayKey: false }).connections).toBe("error");
    expect(levels({ ...HEALTHY, connections: [], gatewayKey: true }).connections).toBe("ok");
    expect(levels({ ...HEALTHY, gatewayKey: false }).connections).toBe("ok");
  });

  test("a deployment that names no agent image is an error, and a warm build that failed with nothing ready warns", () => {
    expect(healthOf({ ...HEALTHY, image: null }, NOW).snapshots).toEqual({ level: "error", reasons: [expect.stringContaining("FACTORY_SANDBOX_IMAGE is not set")] });
    expect(levels({ ...HEALTHY, warm: [{ repo: "acme/web", ready: true, newest: "failed", state: "failed" }] }).snapshots, "an older ready snapshot still serves").toBe("ok");
    expect(healthOf({ ...HEALTHY, warm: [{ repo: "acme/web", ready: false, newest: "failed", state: "failed" }] }, NOW).snapshots.level).toBe("warn");
  });
});

describe("tickSteps", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 12, minute));

  test("reads each stored step as ran, skipped or failed, in the tick's order", () => {
    expect(tickSteps({ kicks: { due: 0, kicked: 0, lagMs: null }, sweep: { kind: "Error", error: "sandbox API 500" }, poll: "not_this_minute" }, [], at(0))).toEqual([
      { name: "kicks", state: "ran" },
      { name: "sweep", state: "failed", failure: { kind: "Error", message: "sandbox API 500", since: at(0).toISOString(), lastAt: at(0).toISOString() } },
      { name: "poll", state: "skipped" },
    ]);
  });

  test("keeps only the first line of a failure's message, at most 200 characters", () => {
    const [query] = tickSteps({ kicks: stepFailure(Object.assign(new Error("Failed query: select * from jobs\nparams: ghp_secret,42"), { name: "DrizzleQueryError" })) }, [], at(0));
    expect(query).toMatchObject({ failure: { kind: "DrizzleQueryError", message: "Failed query: select * from jobs" } });
    const [long] = tickSteps({ kicks: stepFailure(new Error("x".repeat(500))) }, [], at(0));
    expect(long?.state === "failed" ? long.failure.message.length : 0).toBe(HEALTH.stepMessageChars);
    expect(tickSteps({ kicks: stepFailure("a thrown string") }, [], at(0))[0]).toMatchObject({ failure: { kind: "Error", message: "a thrown string" } });
  });

  test("a streak of failures keeps its first run's time across skipped minutes and ends when the step runs", () => {
    const failed = { kind: "Error", error: "sandbox API 500" };
    const first = tickSteps({ sweep: failed }, [], at(0));
    const skipped = tickSteps({ sweep: "not_this_minute" }, first, at(1));
    const again = tickSteps({ sweep: failed }, skipped, at(10));
    const ran = tickSteps({ sweep: { listed: 0 } }, again, at(20));
    const fresh = tickSteps({ sweep: failed }, ran, at(30));
    expect([skipped, again, fresh].map((steps) => streakOf(steps[0])?.since)).toEqual([at(0).toISOString(), at(0).toISOString(), at(30).toISOString()]);
    expect(ran).toEqual([{ name: "sweep", state: "ran" }]);
    expect(tickSteps({ sweep: failed }, first, at(0)), "a retried tick keeps its streak at its own minute").toEqual(first);
  });
});

test("worstLevel picks the most severe level, and ok for none", () => {
  expect([worstLevel([]), worstLevel(["ok", "warn"]), worstLevel(["warn", "error", "ok"])]).toEqual(["ok", "warn", "error"]);
});
