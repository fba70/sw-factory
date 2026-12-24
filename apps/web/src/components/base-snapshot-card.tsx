import { SNAPSHOT_BUILD_MAX_FAILURES, type BaseSnapshotPhase, baseSnapshotPhase } from "@factory/core";
import type { BaseSnapshotOverview } from "@factory/db";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { AsciiSweep } from "./ascii/ascii-sweep";
import { buildBaseSnapshotAgain } from "../app/(dashboard)/health/base-snapshot-actions";
import { BuildAgainButton } from "./health/build-again-button";
import { DropParam } from "./kit/drop-param";
import { LocalTime } from "./local-time";

const NEEDED = "Jobs and subscription sign-ins need it.";

type Shown = { state: BaseSnapshotPhase; badge: ReactNode; description: ReactNode; error?: string; again?: true };

const STARTS = (ticking: boolean, build: string) => (ticking ? `${build} starts within a minute.` : `Reconcile has not run yet. It starts ${build.toLowerCase()}.`);

function shownOf(overview: BaseSnapshotOverview | null, ticking: boolean): Shown {
  if (!overview) return { state: "not_started", badge: <Badge variant="outline">Not started</Badge>, description: STARTS(ticking, "The first build") };
  const { state, newest } = overview;
  switch (state.kind) {
    case "ready":
      return { state: "ready", badge: <Badge variant="success">Ready</Badge>, description: newest.status === "ready" ? <>since <LocalTime iso={newest.finishedAt.toISOString()} className="tabular-nums" /></> : null };
    case "building":
      return { state: "building", badge: <Badge variant="secondary">Building</Badge>, description: <>since <LocalTime iso={newest.startedAt.toISOString()} className="tabular-nums" /></> };
    case "missing":
      return {
        state: baseSnapshotPhase(state),
        badge: baseSnapshotPhase(state) === "failed" ? <Badge variant="error">Failed</Badge> : <Badge variant="outline">Not started</Badge>,
        description: STARTS(ticking, `Build ${state.failures + 1} of ${SNAPSHOT_BUILD_MAX_FAILURES}`),
        error: newest.status === "failed" ? newest.error : undefined,
      };
    case "exhausted":
      return {
        state: "exhausted",
        badge: <Badge variant="error">Failed</Badge>,
        description: `${state.failures} builds failed in a row. Reconcile stopped retrying.`,
        error: newest.status === "failed" ? newest.error : undefined,
        again: true,
      };
  }
}

const NOTICE = { started: "The build started.", not_started: "The build could not start. Try again." } as const;

/** One hairline status row. It grows only to show a failed build's error. */
/** `ticking` is false while reconcile has never run, which is what starts a build. */
export function BaseSnapshotCard({ overview, notice, ticking = true }: { overview: BaseSnapshotOverview | null; notice: keyof typeof NOTICE | null; ticking?: boolean }) {
  const shown = shownOf(overview, ticking);
  return (
    <section aria-label="Base sandbox snapshot" data-base-snapshot={shown.state} className="flex flex-col gap-2 text-xs">
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted-foreground">Base sandbox snapshot</span>
        {shown.badge}
        {shown.state === "building" ? <AsciiSweep className="text-[11px]" /> : null}
        {shown.description ? <span className="min-w-0 text-faint-foreground">{shown.description}</span> : null}
        {shown.state === "ready" ? null : <span className="min-w-0 text-faint-foreground">{NEEDED}</span>}
        {notice ? (
          <span role="status" className="text-muted-foreground">
            {NOTICE[notice]}
            <DropParam name="base" />
          </span>
        ) : null}
        {shown.again ? (
          <form action={buildBaseSnapshotAgain} className="ms-auto">
            <BuildAgainButton />
          </form>
        ) : null}
      </div>
      {shown.error ? <pre className="max-h-32 overflow-auto rounded-md bg-muted px-2 py-1.5 font-mono text-xs whitespace-pre-wrap break-words">{shown.error}</pre> : null}
    </section>
  );
}
