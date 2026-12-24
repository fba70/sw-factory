import { listActivity, resolveActors } from "@factory/db";
import { ChevronDownIcon, ChevronUpIcon, HistoryIcon } from "lucide-react";
import Link from "next/link";
import { ActivityList } from "@/components/activity/activity-list";
import { ActivityLive } from "@/components/activity/activity-live";
import { ActorNamesProvider } from "@/components/activity/actor-names";
import { Button } from "@/components/ui/button";
import { EmptyPane } from "@/components/empty-pane";
import { KbdHint } from "@/components/kit/kbd-hint";
import { KEYS } from "@/components/palette/shortcuts";
import { requirePrincipal } from "../../../principal";
import { db } from "../../../services";
import { Page } from "@/components/shell/page";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Activity");

export const dynamic = "force-dynamic";

const PAGE = 50;

const beforeOf = (value: string | string[] | undefined): number | undefined => {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ before?: string | string[] }> }) {
  await requirePrincipal();
  const before = beforeOf((await searchParams).before);
  const page = await listActivity(db().db, { before, limit: PAGE });
  const names = await resolveActors(db().db, page.actors);
  return (
    <Page
      title="Activity"
      summary={
        page.entries.length > 1 ? (
          <span className="hidden items-center gap-4 lg:flex">
            <KbdHint shortcut={KEYS.activity.move} />
            <KbdHint shortcut={KEYS.activity.open} className="[body:has(li[data-no-target][data-active])_&]:hidden" />
          </span>
        ) : null
      }
    >
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">Who did what, newest first, across every job. Times are in your time zone.</p>
        {before !== undefined ? (
          <p className="text-muted-foreground text-xs">
            Older entries. New activity shows on the{" "}
            <Link href="/activity" className="text-foreground underline underline-offset-4">
              first page
            </Link>
            .
          </p>
        ) : null}
      </header>
      {before === undefined ? <ActivityLive newest={Number(page.entries[0]?.key ?? 0)} /> : null}
      {page.entries.length === 0 ? (
        <EmptyPane icon={HistoryIcon} title="No activity yet" body="Filing a job, answering, steering, stopping and merging show up here." />
      ) : (
        <ActorNamesProvider names={names}>
          <ActivityList entries={page.entries} label="Activity" keys />
        </ActorNamesProvider>
      )}
      {page.newer !== null || page.next !== null ? (
        <nav aria-label="Pages" className="flex justify-center gap-2">
          {page.newer?.before ? (
            <Button variant="ghost" size="sm" render={<Link href="/activity" />}>
              Newest
            </Button>
          ) : null}
          {page.newer ? (
            <Button variant="ghost" size="sm" render={<Link href={page.newer.before === null ? "/activity" : `/activity?before=${page.newer.before}`} />}>
              <ChevronUpIcon />
              Newer
            </Button>
          ) : null}
          {page.next !== null ? (
            <Button variant="ghost" size="sm" render={<Link href={`/activity?before=${page.next}`} />}>
              <ChevronDownIcon />
              Older
            </Button>
          ) : null}
        </nav>
      ) : null}
    </Page>
  );
}
