import { describe, expect, test } from "@factory/testing/test";
import { dayPeriod, newestClaimFirst, presetPeriod, snapshotSaw, STAGE_GROUPS } from "./job-list";
import { STAGES } from "./stages";

describe("STAGE_GROUPS", () => {
  test("every stage is in exactly one group of live jobs, and the archived group holds the stages retention archives", () => {
    const groups = Object.values(STAGE_GROUPS);
    expect(groups.filter((g) => !g.archived).flatMap((g) => g.stages).sort()).toEqual([...STAGES].sort());
    expect(groups.filter((g) => g.archived).flatMap((g) => g.stages)).toEqual(["merged", "failed"]);
  });
});

describe("presetPeriod", () => {
  const now = new Date("2026-12-08T15:30:00Z");

  test("the rolling presets end now", () => {
    expect(presetPeriod("7d", now)).toEqual({ from: new Date("2026-12-01T15:30:00Z"), to: now });
    expect(presetPeriod("30d", now)).toEqual({ from: new Date("2026-11-08T15:30:00Z"), to: now });
    expect(presetPeriod("90d", now)).toEqual({ from: new Date("2026-09-09T15:30:00Z"), to: now });
  });

  test("this month starts at midnight UTC on the first", () => {
    expect(presetPeriod("month", now)).toEqual({ from: new Date("2026-12-01T00:00:00Z"), to: now });
  });
});

describe("dayPeriod", () => {
  test("includes the whole last day", () => {
    expect(dayPeriod(new Date("2026-12-01"), new Date("2026-12-01"))).toEqual({ from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-02T00:00:00Z") });
  });
});

describe("snapshotSaw", () => {
  test("below xmin it saw, at or past xmax it did not, and in between it saw unless the transaction was running", () => {
    const snapshot = "100:110:100,103,107";
    expect(["99", "100", "102", "103", "107", "109", "110", "500"].map((tx) => snapshotSaw(snapshot, tx))).toEqual([true, false, true, false, false, true, false, false]);
    expect(snapshotSaw("100:100:", "99"), "an empty running list").toBe(true);
  });
});

describe("newestClaimFirst", () => {
  test("newest claim first, then the higher job id, as jobListQuery orders", () => {
    const job = (id: string, at: string) => ({ id, claimedAt: new Date(at) });
    const rows = [job("dashboard:a", "2026-12-01T10:00:00Z"), job("dashboard:c", "2026-12-01T11:00:00Z"), job("dashboard:b", "2026-12-01T10:00:00Z")];
    expect(rows.sort(newestClaimFirst).map((r) => r.id)).toEqual(["dashboard:c", "dashboard:b", "dashboard:a"]);
  });
});
