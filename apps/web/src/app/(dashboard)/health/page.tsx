import { can, type FailureStreak, HARNESSES, type HealthReadings, healthOf, type Source, type TickStep, worstLevel } from "@factory/core";
import { type BuildMark, type RepoBuilds, snapshotHistory } from "@factory/db";
import { ChevronRightIcon, CheckIcon, CircleAlertIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { type BarBuild, type BarImage, BuildBars } from "@/components/health/build-bars";
import { BUILD_SLOTS } from "@/components/health/build-slots";
import { type ConsoleCheck, HealthConsole } from "@/components/health/health-console";
import { Page } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { healthReadings } from "../../../health-readings";
import { formatAgo, formatUtc, NEVER } from "../../../live/format";
import { tickSummary, warmLabel, warmLine } from "../../../health-view";
import { requirePrincipal } from "../../../principal";
import { db } from "../../../services";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Health");

export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<Source, string> = { dashboard: "Dashboard", github: "GitHub", linear: "Linear", slack: "Slack", onboarding: "Onboarding" };

/** Every other webhook state is a problem, which the detail already lists above its readings. */
const HOOK_HERE = "The GitHub App sends its webhooks to this factory.";

const METHOD = { api_key: "API key", subscription: "Subscription" } as const;
const METHOD_ON = { api_key: "an API key", subscription: "a subscription" } as const;

function When({ at, now }: { at: Date; now: Date }) {
  return (
    <time dateTime={at.toISOString()} title={formatUtc(at, now)}>
      {formatAgo(now.getTime() - at.getTime())}
    </time>
  );
}

const whenOr = (at: Date | null | undefined, now: Date) => (at ? <When at={at} now={now} /> : NEVER);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const Rows = ({ children }: { children: ReactNode }) => <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-muted-foreground tabular-nums [&_dd]:min-w-0 [&_dd]:text-foreground">{children}</dl>;

const FixLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Button className="press w-full justify-between" data-fix={href} render={<Link href={href} />} size="sm" variant="ghost">
    {children}
    <ChevronRightIcon className="text-muted-foreground" />
  </Button>
);

function Sources({ r, now }: { r: HealthReadings; now: Date }) {
  return (
    <>
      <ul className="flex flex-col gap-1.5">
        {r.sources.map((source) => (
          <li key={source.source} data-source={source.source} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 tabular-nums">
            <span className="text-muted-foreground">{SOURCE_LABEL[source.source]}</span>
            {source.last ? (
              <span className="text-pretty">
                Last delivery <When at={source.last.at} now={now} />: <span className="font-mono text-xs">{source.last.event}</span>, {source.last.verdict}. {source.lastDay} in the last 24 hours.
              </span>
            ) : (
              <span>No delivery recorded yet.</span>
            )}
          </li>
        ))}
      </ul>
      {r.hook === "not_asked" ? null : (
        <p className="text-muted-foreground empty:hidden" data-hook={r.hook}>
          {r.hook === "here" ? HOOK_HERE : null}
        </p>
      )}
    </>
  );
}

/** Which harnesses can run, and on what: the gateway key runs Claude Code and Codex with no saved connection. */
function connectionsReading(r: HealthReadings): string {
  const runs = [...(r.gatewayKey ? [`${HARNESSES.claude.label} and ${HARNESSES.codex.label} on AI Gateway`] : []), ...r.connections.map((c) => `${HARNESSES[c.provider].label} on ${METHOD_ON[c.method]}`)];
  return runs.length > 0 ? runs.join(" · ") : "No harness can run";
}

function Connections({ r, now }: { r: HealthReadings; now: Date }) {
  return (
    <Rows>
      <dt>AI Gateway key</dt>
      <dd data-gateway-key={r.gatewayKey}>{r.gatewayKey ? "Set" : "Not set"}</dd>
      {r.connections.map((c) => (
        <div key={c.provider} className="contents" data-provider={c.provider}>
          <dt>{HARNESSES[c.provider].label}</dt>
          <dd>
            {METHOD[c.method]}, saved <When at={c.updatedAt} now={now} />
            {c.login ? `, newest sign-in ${c.login}` : ""}
          </dd>
        </div>
      ))}
    </Rows>
  );
}

function Sandboxes({ r, now }: { r: HealthReadings; now: Date }) {
  if (!r.sweep) return <p className="text-muted-foreground">Reconcile records the count every 10 minutes.</p>;
  return (
    <Rows>
      <dt>In the project</dt>
      <dd data-listed={r.sweep.reading.listed}>{r.sweep.reading.listed} live</dd>
      <dt>Counted</dt>
      <dd>
        <When at={r.sweep.at} now={now} />
      </dd>
    </Rows>
  );
}

const failureText = ({ kind, message }: FailureStreak, owner: boolean) => (owner && message ? `${kind}: ${message}` : kind);

function stepLine(step: TickStep, owner: boolean): string {
  if (step.state === "ran") return "ran";
  if (step.state === "failed") return `failed, ${failureText(step.failure, owner)}`;
  return step.failure ? `not this minute, last run failed, ${failureText(step.failure, owner)}` : "not this minute";
}

function Reconcile({ r, now, owner }: { r: HealthReadings; now: Date; owner: boolean }) {
  const swept = r.sweep ? Object.entries(r.sweep.reading.swept).map(([reason, n]) => `${n} ${reason.replaceAll("_", " ")}`) : [];
  return (
    <Rows>
      <dt>Last tick</dt>
      <dd data-tick={r.tick?.at.toISOString() ?? "never"}>{whenOr(r.tick?.at, now)}</dd>
      {r.tick?.steps.map((step) => (
        <div key={step.name} className="contents" data-step={step.name} data-state={step.state}>
          <dt>{step.name} step</dt>
          <dd className={cn("break-words", step.state === "failed" && "text-destructive-foreground!")}>{stepLine(step, owner)}</dd>
        </div>
      ))}
      <dt>Last sweep</dt>
      <dd data-sweep={r.sweep?.at.toISOString() ?? "never"}>
        {r.sweep ? (
          <>
            <When at={r.sweep.at} now={now} />, {swept.length > 0 ? `terminated ${swept.join(", ")}` : "terminated nothing"}
          </>
        ) : (
          NEVER
        )}
      </dd>
    </Rows>
  );
}

function Snapshots({ r }: { r: HealthReadings }) {
  return (
    <Rows>
      <dt>Agent image</dt>
      <dd className="break-all" data-agent-image={r.image === null ? "missing" : "set"}>
        {r.image === null ? "Not set" : <span className="font-mono text-xs">{r.image}</span>}
      </dd>
      {r.warm.map((w) => (
        <div key={w.repo} className="contents" data-warm={w.repo}>
          <dt>{w.repo}</dt>
          <dd data-warm-state={w.state}>{warmLine(w)}</dd>
        </div>
      ))}
    </Rows>
  );
}

const barsOf = (builds: readonly BuildMark[], owner: boolean): BarBuild[] =>
  builds.map((b) => ({ id: b.id, status: b.status, startedAt: b.startedAt, finishedAt: b.finishedAt, error: owner && b.error ? (b.error.split("\n", 1)[0] ?? null) : null }));

const imagesOf = (r: HealthReadings, history: readonly RepoBuilds[], owner: boolean): BarImage[] =>
  r.warm.map((w) => ({ id: w.repo, name: w.repo, detail: "warm snapshot", state: warmLabel(w.state), builds: barsOf(history.find((h) => h.repo === w.repo)?.builds ?? [], owner) }));

export default async function HealthPage() {
  const me = await requirePrincipal();
  const owner = can(me.role, "change_settings");
  const now = new Date();
  const [r, history] = await Promise.all([healthReadings(now, { askGitHub: owner }), snapshotHistory(db().db, BUILD_SLOTS)]);
  const health = healthOf(r, now);
  const levels = Object.values(health).map((section) => section.level);
  const overall = worstLevel(levels);
  const attention = levels.filter((level) => level !== "ok").length;
  const fix = (href: string, label: string) => (owner ? <FixLink href={href}>{label}</FixLink> : null);
  const lastDelivery = r.sources.reduce<Date | null>((newest, source) => (source.last && (!newest || source.last.at > newest) ? source.last.at : newest), null);
  const lastSaved = r.connections.reduce<Date | null>((newest, c) => (!newest || c.updatedAt > newest ? c.updatedAt : newest), null);
  const newestBuild = history.flatMap((repo) => repo.builds).reduce<Date | null>((newest, { startedAt, finishedAt }) => (!newest || (finishedAt ?? startedAt) > newest ? (finishedAt ?? startedAt) : newest), null);
  const warmReady = r.warm.filter((w) => w.ready).length;

  const checks: ConsoleCheck[] = [
    {
      id: "sources",
      title: "Sources",
      description: "Where jobs come from, and the last delivery each one sent.",
      ...health.sources,
      reading: `${r.sources.map((source) => SOURCE_LABEL[source.source]).join(", ")} · ${plural(r.sources.reduce((n, source) => n + source.lastDay, 0), "delivery", "deliveries")} in 24h`,
      updated: whenOr(lastDelivery, now),
      detail: <Sources r={r} now={now} />,
      fix: fix("/setup/github-app", "Open the GitHub App setup"),
    },
    {
      id: "connections",
      title: "Provider connections",
      description: "The harnesses a job can run on.",
      ...health.connections,
      reading: connectionsReading(r),
      // Provider connections are configuration: with only the server's key nothing was ever saved, which is not a missing reading.
      updated: lastSaved ? <When at={lastSaved} now={now} /> : null,
      detail: <Connections r={r} now={now} />,
      fix: fix("/settings/harnesses", "Open Harnesses"),
    },
    {
      id: "sandboxes",
      title: "Sandboxes",
      description: "Live sandboxes, from the last sweep.",
      ...health.sandboxes,
      reading: r.sweep ? `${r.sweep.reading.listed} live` : "No sweep yet",
      updated: whenOr(r.sweep?.at, now),
      detail: <Sandboxes r={r} now={now} />,
      fix: null,
    },
    {
      id: "reconcile",
      title: "Reconcile",
      description: "A task that a cron job starts when something is due, at least every 10 minutes. It kicks due jobs, builds snapshots and sweeps sandboxes.",
      ...health.reconcile,
      reading: tickSummary(r.tick?.steps ?? null),
      updated: whenOr(r.tick?.at, now),
      detail: <Reconcile r={r} now={now} owner={owner} />,
      fix: null,
    },
    {
      id: "snapshots",
      title: "Snapshots",
      description: "The agent image a sandbox starts from, and each repo's warm snapshot built on it.",
      ...health.snapshots,
      reading: `Agent image: ${r.image === null ? "not set" : "set"}${r.warm.length > 0 ? ` · ${warmReady} of ${plural(r.warm.length, "repo")} warm` : ""}`,
      updated: newestBuild ? <When at={newestBuild} now={now} /> : null,
      detail: <Snapshots r={r} />,
      fix: r.warm.some((w) => !w.ready) ? fix("/repos", "Open Repositories") : null,
    },
  ];

  return (
    <Page
      title="Health"
      width="6xl"
      actions={
        <span
          className={cn(
            "flex h-7 items-center gap-1.5 rounded-full border px-2.5 font-medium text-xs",
            overall === "ok" ? "border-success/30 bg-success/8 text-success-foreground" : overall === "warn" ? "border-warning/40 bg-warning/10 text-warning-foreground" : "border-destructive/30 bg-destructive/8 text-destructive-foreground",
          )}
          data-overall={overall}
        >
          {overall === "ok" ? <CheckIcon className="size-3.5" /> : <CircleAlertIcon className="size-3.5" />}
          {overall === "ok" ? (
            <>
              <span className="sm:hidden">All clear</span>
              <span className="hidden sm:inline">Everything is working</span>
            </>
          ) : (
            `${attention} need${attention === 1 ? "s" : ""} attention`
          )}
        </span>
      }
    >
      <HealthConsole checks={checks} history={<BuildBars images={imagesOf(r, history, owner)} ticking={r.tick !== null} />} />
    </Page>
  );
}
