import { CHECK_NAME_LABELS, type EvidenceCheck, formatDuration, shortSha } from "@factory/core";
import { CircleCheckIcon, CircleXIcon, TriangleAlertIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import type { ChecksView } from "../../live/timeline";
import { DetailRow } from "./detail-row";

/** One line per check, and the scrubbed end of a failing check's output under it. */
export function CheckList({ checks }: { checks: readonly EvidenceCheck[] }) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Checks">
      {checks.map((check, i) => (
        <li key={`${check.name}-${i}`} data-check={check.name} data-passed={check.passed} className="flex flex-col gap-1">
          <span className={`flex items-center gap-1.5 ${check.passed ? "" : "text-destructive-foreground"}`}>
            {check.passed ? <CircleCheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" /> : <CircleXIcon aria-hidden className="size-3.5 shrink-0" />}
            <span className="font-medium">{CHECK_NAME_LABELS[check.name]}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {check.passed ? "passed" : check.exitCode === null ? "was stopped" : `exited ${check.exitCode}`} · {formatDuration(check.durationMs)}
            </span>
          </span>
          {!check.passed && check.outputTail ? (
            <pre aria-label={`${CHECK_NAME_LABELS[check.name]} output`} className="max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-words">
              {check.outputTail}
            </pre>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function checksTitle(checks: Pick<ChecksView, "sha" | "checks" | "error">): string {
  const at = shortSha(checks.sha);
  if (checks.error) return `The checks did not run at ${at}`;
  const passed = checks.checks.filter((c) => c.passed).length;
  return passed === checks.checks.length ? `Checks passed at ${at}` : `Checks failed at ${at}: ${passed}/${checks.checks.length} passed`;
}

function ChecksSummary({ checks }: { checks: ChecksView }) {
  if (checks.running) {
    return (
      <>
        <Spinner className="size-3 shrink-0" />
        <span className="truncate">
          Running the recipe&apos;s checks at <span className="font-mono text-xs">{shortSha(checks.sha)}</span>
        </span>
      </>
    );
  }
  const failed = checks.checks.some((c) => !c.passed);
  const Icon = checks.error ? TriangleAlertIcon : failed ? CircleXIcon : CircleCheckIcon;
  const tone = checks.error ? "text-warning-foreground" : failed ? "text-destructive-foreground" : "text-success-foreground";
  return (
    <>
      <Icon aria-hidden className={`size-3.5 shrink-0 ${tone}`} />
      <span className="truncate">{checksTitle(checks)}</span>
    </>
  );
}

/** The latest checks of the attempt's PR head. They do not gate the merge. */
export function ChecksPanel({ checks }: { checks: ChecksView | null }) {
  if (!checks) return null;
  const needsLook = Boolean(checks.error) || checks.checks.some((c) => !c.passed);
  return (
    <DetailRow key={`${checks.sha}:${checks.running ? "running" : needsLook ? "look" : "ok"}`} label="Recipe checks" summary={<ChecksSummary checks={checks} />} defaultOpen={!checks.running && needsLook}>
      <div className="flex flex-col gap-2">
        {checks.running ? null : checks.error ? <p className="text-pretty text-warning-foreground">{checks.error}</p> : <CheckList checks={checks.checks} />}
        <p className="text-xs text-muted-foreground">The factory runs these in a sandbox of their own. They do not block or allow a merge.</p>
      </div>
    </DetailRow>
  );
}

/** The checks in one bordered pill, as a review header shows them: `3/3 checks`, running, or not run. */
export function ChecksPill({ checks, className }: { checks: ChecksView; className?: string }) {
  const passed = checks.checks.filter((c) => c.passed).length;
  const failed = passed < checks.checks.length;
  const Icon = checks.error ? TriangleAlertIcon : failed ? CircleXIcon : CircleCheckIcon;
  const tone = checks.error ? "text-warning-foreground" : failed ? "text-destructive-foreground" : "text-success-foreground";
  return (
    <span title={checks.running ? undefined : checksTitle(checks)} className={`items-center gap-1.5 rounded-lg border px-2 py-1 text-xs ${className ?? "flex"}`}>
      {checks.running ? <Spinner className="size-3" /> : <Icon aria-hidden className={`size-3.5 ${tone}`} />}
      <span className="tabular-nums">{checks.running ? "Checks running" : checks.error ? "Checks did not run" : `${passed}/${checks.checks.length} checks`}</span>
    </span>
  );
}
