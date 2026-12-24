import { harnessLabel, modelLabel } from "@factory/core";
import { loadSettings, spendSummary } from "@factory/db";
import Link from "next/link";
import { PeriodControl } from "@/components/insight/period-control";
import { BUCKET_TEXT, spendPointOf } from "@/components/insight/spend-buckets";
import { SpendChart } from "@/components/insight/spend-chart";
import { type SpendGrouping, SpendSplitCard } from "@/components/insight/spend-split-card";
import { SpendTable, type SpendTableRow } from "@/components/insight/spend-table";
import { Page } from "@/components/shell/page";
import { type SearchParams, spendViewOf } from "../../../list-query";
import { requirePrincipal } from "../../../principal";
import { formatDayRange, formatRange } from "../../../live/format";
import { db } from "../../../services";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Spend");

export const dynamic = "force-dynamic";

const utcDay = (at: Date) => at.toISOString().slice(0, 10);

export default async function SpendPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requirePrincipal();
  const now = new Date();
  const view = spendViewOf(await searchParams, now);
  const [summary, { computeUsdPerHour }] = await Promise.all([spendSummary(db().db, view.period, now), loadSettings(db().db)]);
  const until = new Date(Math.min(view.period.to.getTime(), now.getTime()));
  const series = { ...summary.series, points: summary.series.points.map(({ start, line }) => spendPointOf(start, line)) };
  const pointLabels = summary.series.points.map(({ start }) => BUCKET_TEXT[summary.series.bucket].label(start));

  const byHarness: SpendTableRow[] = summary.byHarness.map((g) => ({ key: g.harness, name: harnessLabel(g.harness), line: g.line, trend: g.trend }));
  const byModel: SpendTableRow[] = summary.byModel.map((g) => ({ key: `${g.harness}:${g.model ?? ""}`, name: `${harnessLabel(g.harness)} · ${g.model === null ? "Default" : modelLabel(g.model)}`, line: g.line, trend: g.trend }));
  const byRepo: SpendTableRow[] = summary.byRepo.map((g) => ({ key: g.repo, name: g.repo, line: g.line, trend: g.trend }));
  const groupings: SpendGrouping[] = [
    { id: "harness", label: "Harness", groups: byHarness.map((r) => ({ id: r.key, label: r.name, line: r.line })) },
    { id: "model", label: "Model", groups: byModel.map((r) => ({ id: r.key, label: r.name, line: r.line })) },
    { id: "repo", label: "Repository", groups: byRepo.map((r) => ({ id: r.key, label: r.name, line: r.line })) },
  ];
  const lastDay = new Date(until.getTime() - 1);
  const ranNothing = byHarness.length === 0 && byRepo.length === 0;

  return (
    <Page title="Spend" width="6xl">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="min-w-0 text-muted-foreground text-sm tabular-nums">
          Model spend and the compute estimate, {view.choice === "custom" ? `${formatDayRange(view.period.from, lastDay)} (UTC days)` : `from ${formatRange(view.period.from, until, now, "UTC")} UTC`}.
        </p>
        <PeriodControl path="/spend" choice={view.choice} from={view.from ?? utcDay(view.period.from)} to={view.to ?? utcDay(lastDay < view.period.from ? view.period.from : lastDay)} />
      </header>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SpendSplitCard total={summary.total} groupings={groupings} usdPerHour={computeUsdPerHour} />
        <SpendChart series={series} usdPerHour={computeUsdPerHour} />
        {/* An empty period says so once, in the totals card, instead of once per breakdown. */}
        {ranNothing ? null : (
          <>
            <SpendTable className="lg:col-span-2" title="By harness" noun={{ one: "harness", many: "harnesses" }} rows={byHarness} pointLabels={pointLabels} usdPerHour={computeUsdPerHour} />
            <SpendTable className="lg:col-span-2" title="By model" noun={{ one: "model", many: "models" }} rows={byModel} pointLabels={pointLabels} usdPerHour={computeUsdPerHour} />
            <SpendTable className="lg:col-span-2" title="By repository" mono noun={{ one: "repository", many: "repositories" }} rows={byRepo} pointLabels={pointLabels} usdPerHour={computeUsdPerHour} />
          </>
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        A turn counts in the period it ended in, under its job&apos;s harness and repository and the model it ran on. Compute counts each sandbox&apos;s awake time inside the period, under its job&apos;s harness, model and repository. Each job&apos;s own numbers are on the{" "}
        <Link href="/jobs" className="text-foreground underline underline-offset-4">
          jobs list
        </Link>
        .
      </p>
    </Page>
  );
}
