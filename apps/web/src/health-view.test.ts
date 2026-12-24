import { describe, expect, test } from "@factory/testing/test";
import { openingCheck, tickSummary, warmLabel, warmLine } from "./health-view";

describe("warm snapshot labels", () => {
  test("Health names the db's warm state and calls it retired only when nothing usable is left", () => {
    expect(warmLabel("stale")).toBe("stale");
    expect(warmLabel("none")).toBe("retired");
    expect(warmLine({ state: "stale", ready: false })).toContain("older base");
    expect(warmLine({ state: "none", ready: false })).toStartWith("Retired");
  });

  test("a build in flight or a failure says whether the ready snapshot still serves", () => {
    expect(warmLine({ state: "building", ready: true })).toBe("Building, the ready snapshot serves meanwhile");
    expect(warmLine({ state: "failed", ready: false })).toBe("Last build failed, jobs start from the base snapshot");
  });
});

describe("tickSummary", () => {
  test("skipped steps read as not due, not as waiting", () => {
    expect(tickSummary([{ name: "kicks", state: "ran" }, { name: "sweep", state: "skipped" }, { name: "poll", state: "skipped" }])).toBe("1 ran · 2 not due");
    expect(tickSummary([{ name: "kicks", state: "failed", failure: { kind: "Error", message: "x", since: "2026-12-08T12:00:00.000Z", lastAt: "2026-12-08T12:00:00.000Z" } }])).toBe("1 failed");
    expect(tickSummary(null)).toBe("Never ticked");
  });
});

describe("openingCheck", () => {
  const checks = [
    { id: "sources", level: "warn" },
    { id: "reconcile", level: "error" },
    { id: "snapshots", level: "ok" },
  ] as const;

  test("opens on the first worst check", () => {
    expect(openingCheck(checks, null)).toBe(1);
  });

  test("opens on the check a build notice belongs to, even when it is ok", () => {
    expect(openingCheck(checks, "snapshots")).toBe(2);
  });
});
