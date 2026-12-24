import { cookies } from "next/headers";
import { cursorText } from "@factory/core";
import { jobKeyOf, listJobGroups, listRepos } from "@factory/db";
import { ChevronDownIcon, ChevronUpIcon, FunnelXIcon, ListIcon } from "lucide-react";
import { AppliedFilters, appliedFilters, FilterMenu, filterScope } from "@/components/jobs/filter-menu";
import { JobsHints, LayoutSwitch, NewJobButton } from "@/components/jobs/jobs-header";
import { EmptyPane } from "@/components/empty-pane";
import { BOARD_EMPTY_COOKIE, JOBS_LAYOUT_COOKIE, layoutOf, showEmptyOf } from "@/components/jobs/jobs-prefs";
import { RememberJobsLayout } from "@/components/jobs/remember-jobs-layout";
import { jobsHref, jobsLocationOf } from "@/components/jobs/jobs-url";
import { JobsLink, OpenJobHints } from "@/components/jobs/keep-job";
import { JobsSummaryProvider, JobsTotal } from "@/components/jobs/jobs-summary";
import { JobsWorkspace } from "@/components/jobs/jobs-workspace";
import { Page } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { jobsViewOf, type SearchParams } from "../../../list-query";
import { requirePrincipal } from "../../../principal";
import { db } from "../../../services";
import { jobPanelContent } from "./job-panel-content";
import { loadJobPanel } from "./panel-action";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Jobs");

export const dynamic = "force-dynamic";

const PAGE = 50;
const NO_COUNTS = { waiting: 0, active: 0, failed: 0, merged: 0, archived: 0 };

export default async function JobsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requirePrincipal();
  const now = new Date();
  const search = await searchParams;
  const view = jobsViewOf(search, now);
  const jar = await cookies();
  const location = jobsLocationOf(search, layoutOf(jar.get(JOBS_LAYOUT_COOKIE)?.value));
  const list = location.layout === "list";
  const [read, repos, panel] = await Promise.all([
    list ? listJobGroups(db().db, { filter: view.filter, after: view.after, limit: PAGE }) : null,
    listRepos(db().db),
    location.job ? jobPanelContent(location.job, now) : null,
  ]);
  const query = new URLSearchParams(view.readParams);
  query.set("view", location.layout);
  const listHref = (after: string | null) => {
    const params = new URLSearchParams(view.readParams);
    if (after !== null) params.set("after", after);
    return jobsHref(params, {});
  };
  const rows = read ? [...read.unpaged, ...read.paged] : [];
  const counts = read?.counts ?? { ...NO_COUNTS };
  const total = Object.values(counts).reduce((n, count) => n + count, 0);
  const filtered = appliedFilters(view.readParams, location.layout).length > 0;
  const period = view.filter.activity;
  return (
    <JobsSummaryProvider>
      <RememberJobsLayout layout={location.layout} />
      <Page
        title="Jobs"
        trail={view.after !== null ? `${filterScope(view.readParams, location.layout)} · older` : filterScope(view.readParams, location.layout)}
        width="full"
        actions={
          <>
            <LayoutSwitch layout={location.layout} hrefs={{ list: jobsHref(query, { layout: "list" }), board: jobsHref(query, { layout: "board" }) }} />
            <FilterMenu location={location} read={view.readParams} choice={view.choice} repos={repos.map((repo) => repo.fullName)} />
            <NewJobButton />
          </>
        }
        summary={
          <span className="flex items-center gap-4">
            {list ? <JobsTotal initial={{ total, listed: rows.length }} laterPage={view.after !== null} /> : null}
            <JobsHints layout={location.layout} listRows={rows.length} filter={{ repo: view.filter.repo, harness: view.filter.harness, model: view.filter.model }} />
            <span className="hidden items-center gap-4 lg:flex">
              <OpenJobHints />
            </span>
          </span>
        }
      >
        <JobsWorkspace
          layout={location.layout}
          showEmptyStages={showEmptyOf(jar.get(BOARD_EMPTY_COOKIE)?.value)}
          jobs={rows.map((row) => ({ ...row, key: jobKeyOf(row.id) }))}
          counts={counts}
          boardFilter={{ repo: view.filter.repo, harness: view.filter.harness, model: view.filter.model }}
          filters={{
            group: view.filter.group,
            repo: view.filter.repo,
            harness: view.filter.harness,
            model: view.filter.model,
            source: view.filter.source,
            // A preset runs up to now; only a custom range has a fixed end.
            period: period === null ? null : { from: period.from, to: view.choice === "custom" ? period.to : null },
          }}
          snapshot={read?.snapshot ?? ""}
          firstPage={view.after === null}
          boundary={read?.next ? (read.paged.at(-1) ?? null) : null}
          appliedFilters={<AppliedFilters read={view.readParams} layout={location.layout} />}
          selected={location.job}
          panel={panel?.body ?? null}
          panelOk={panel?.ok ?? false}
          loadPanel={loadJobPanel}
          empty={
            filtered ? (
              <EmptyPane
                icon={FunnelXIcon}
                title="No jobs match these filters"
                body={period !== null ? "Clear a filter or pick a longer period." : "Clear a filter to see more jobs."}
                action={
                  <Button variant="outline" render={<JobsLink href="/jobs" />}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyPane icon={ListIcon} title="No jobs yet" body="Jobs show up here once they are filed." action={<NewJobButton labelled />} />
            )
          }
          pageNote={
          view.after !== null ? (
            <p className="border-b px-4 py-2 text-muted-foreground text-xs">
              Older jobs, newest claim first. Needs you and Failed are on the{" "}
              <JobsLink href={listHref(null)} className="text-foreground underline underline-offset-4">
                first page
              </JobsLink>
              .
            </p>
          ) : null
        }
        pager={
            view.after !== null || read?.next ? (
              <nav aria-label="Pages" className="flex justify-center gap-2 py-3">
                {read?.newer?.after ? (
                  <Button variant="ghost" size="sm" render={<JobsLink href={listHref(null)} />}>
                    Newest
                  </Button>
                ) : null}
                {read?.newer ? (
                  <Button variant="ghost" size="sm" render={<JobsLink href={listHref(read.newer.after === null ? null : cursorText(read.newer.after))} />}>
                    <ChevronUpIcon />
                    Newer
                  </Button>
                ) : null}
                {read?.next ? (
                  <Button variant="ghost" size="sm" render={<JobsLink href={listHref(cursorText(read.next))} />}>
                    <ChevronDownIcon />
                    Older
                  </Button>
                ) : null}
              </nav>
            ) : null
          }
        />
      </Page>
    </JobsSummaryProvider>
  );
}
