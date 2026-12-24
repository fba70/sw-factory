import type { HealthLevel, TickStep, WarmReading, WarmSnapshotState } from "@factory/core";

/** How Health labels a warm snapshot. It reads the repo's `state` from the same db overview /repos shows, and only names it. */
export type WarmLabel = "ready" | "building" | "failed" | "stale" | "retired";

/** `none` only happens once every build that was ready is gone, so nothing usable is left: the snapshot was retired. */
export const warmLabel = (state: WarmSnapshotState): WarmLabel => (state === "none" ? "retired" : state);

export function warmLine(w: Pick<WarmReading, "state" | "ready">): string {
  const meanwhile = w.ready ? "the ready snapshot serves meanwhile" : "jobs start from the base snapshot meanwhile";
  switch (w.state) {
    case "ready":
      return "Ready";
    case "building":
      return `Building, ${meanwhile}`;
    case "failed":
      return `Last build failed, ${w.ready ? "the ready snapshot still serves" : "jobs start from the base snapshot"}`;
    case "stale":
      return "Stale, built on an older base, so jobs start from the base snapshot until a rebuild finishes";
    case "none":
      return "Retired, so jobs start from the base snapshot until a rebuild finishes";
  }
}

const TICK_LABEL: Record<TickStep["state"], string> = { ran: "ran", failed: "failed", skipped: "not due" };

/** The Reconcile row's one line. A skipped step was not due this minute, which is not a backlog. */
export function tickSummary(steps: readonly TickStep[] | null): string {
  if (!steps) return "Never ticked";
  const states = ["ran", "failed", "skipped"] as const;
  return (
    states
      .map((state) => [steps.filter((step) => step.state === state).length, TICK_LABEL[state]] as const)
      .flatMap(([n, label]) => (n > 0 ? [`${n} ${label}`] : []))
      .join(" · ") || "No steps"
  );
}

const RANK: Record<HealthLevel, number> = { ok: 0, warn: 1, error: 2 };

/** The check the page opens on: the one asked for, such as Snapshots after a base build was started, else the first worst. */
export function openingCheck<Id extends string>(checks: readonly { id: Id; level: HealthLevel }[], asked: Id | null): number {
  const wanted = asked === null ? -1 : checks.findIndex((check) => check.id === asked);
  if (wanted >= 0) return wanted;
  return checks.reduce((worst, check, i) => (RANK[check.level] > RANK[checks[worst]?.level ?? "ok"] ? i : worst), 0);
}
