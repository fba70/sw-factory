"use client";

import { jobPath, STAGE_GROUPS, type StageGroup } from "@factory/core";
import { ArchiveIcon, ChevronRightIcon, CircleAlertIcon, CircleCheckIcon, CircleDotIcon, CircleXIcon, ListIcon, type LucideIcon } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { failedToneOf, STAGE_META } from "@/components/board/stage-meta";
import { formatAge, formatUtc } from "@/live/format";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ListRow, RowGroup } from "./jobs-model";
import { type JobsNav, openOnPlainClick } from "./jobs-nav";
import { jobsHref } from "./jobs-url";
import { JobsLink } from "./keep-job";
import { EmptyPane } from "@/components/empty-pane";
import { StatusMark, toneDot } from "./status-pill";

const spring = { type: "spring", stiffness: 500, damping: 40 } as const;

const GROUP_ICON: Readonly<Record<StageGroup, { icon: LucideIcon; tone: string }>> = {
  waiting: { icon: CircleAlertIcon, tone: STAGE_META.waiting.tone },
  active: { icon: CircleDotIcon, tone: "text-muted-foreground" },
  failed: { icon: CircleXIcon, tone: STAGE_META.failed.tone },
  merged: { icon: CircleCheckIcon, tone: STAGE_META.merged.tone },
  archived: { icon: ArchiveIcon, tone: "text-muted-foreground/72" },
};

/** The row's one pill: its short status, or the stage name when nothing is worth saying. */
function RowStatus({ row }: { row: ListRow }) {
  const { status } = row;
  return status ? (
    <StatusMark pill label={status.label} dot={toneDot(status.tone)} busy={status.busy} title={status.line} className="max-w-40" />
  ) : (
    <StatusMark pill label={STAGE_META[row.stage].label} dot={STAGE_META[row.stage].dot} className="max-w-40" />
  );
}

function Row({ row, now, nav }: { row: ListRow; now: number; nav: JobsNav }) {
  const selected = nav.selected === row.id;
  const open = () => nav.open(row.id);
  // An interrupted job is listed under Needs you, so its mark says so instead of naming the stage it stopped in.
  const stage = STAGE_META[row.interrupted && !row.archived ? "waiting" : row.stage];
  return (
    <motion.li
      {...nav.itemProps(row.id)}
      animate={{ height: "auto", opacity: 1 }}
      className="group/issue scroll-mt-9 border-b outline-none last:border-b-0"
      initial={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
      data-job={row.id}
      data-selected={selected || undefined}
    >
      <Link
        href={jobPath(row.id)}
        onClick={(event) => openOnPlainClick(event, open)}
        className={cn(
          "relative flex h-10 w-full cursor-pointer items-center gap-3 px-4 text-left focus-ring-inset transition-colors duration-150 hover:bg-accent/60 focus-visible:bg-accent group-data-active/issue:bg-accent @3xl:h-9 @3xl:px-5",
          selected && "bg-accent",
        )}
      >
        <span aria-hidden className={cn("absolute inset-y-0 left-0 w-0.5 bg-primary", selected ? "block" : "hidden group-data-active/issue:block")} />
        <span className="hidden w-20 shrink-0 font-mono text-muted-foreground text-xs @md:block">{row.key}</span>
        <stage.icon role="img" aria-label={stage.label} className={cn("size-3.5 shrink-0", row.stopped ? "text-muted-foreground" : stage.tone, row.live && "animate-pulse motion-reduce:animate-none")} />
        <span data-title className="min-w-0 flex-1 truncate text-[13px]">
          {row.title}
        </span>
        <RowStatus row={row} />
        <span className="hidden w-40 shrink-0 truncate text-right text-muted-foreground text-xs @3xl:block">{row.agent}</span>
        <span className="hidden w-8 shrink-0 text-right text-muted-foreground text-xs tabular-nums @xl:block" title={`Last activity ${formatUtc(row.lastActivityAt, new Date(now))}`}>
          {formatAge(now - row.lastActivityAt.getTime())}
        </span>
      </Link>
    </motion.li>
  );
}

function Group({ group, rows, count, collapsed, onToggle, now, nav }: RowGroup & { collapsed: boolean; onToggle: () => void; now: number; nav: JobsNav }) {
  const { icon: Icon, tone: groupTone } = GROUP_ICON[group];
  const tone = group === "failed" ? failedToneOf(rows.map((row) => row.stopped), count) : groupTone;
  const label = STAGE_GROUPS[group].label;
  return (
    <section data-group={group}>
      <div className="sticky top-0 z-10 flex h-9 items-center border-b bg-background pe-2">
        <button
          aria-expanded={!collapsed}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 ps-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @3xl:ps-5"
          onClick={onToggle}
          type="button"
        >
          <ChevronRightIcon aria-hidden className={cn("size-3.5 text-muted-foreground transition-transform duration-200 ease-out", !collapsed && "rotate-90")} />
          <Icon aria-hidden className={cn("size-3.5", tone)} />
          <span className="font-medium text-[13px]">{label}</span>
          <span className="text-muted-foreground text-xs tabular-nums">{rows.length < count ? `${rows.length} of ${count}` : count}</span>
        </button>
      </div>
      <AnimatePresence initial={false}>
        {collapsed ? null : (
          <motion.ul aria-label={label} animate={{ height: "auto" }} className="overflow-hidden" exit={{ height: 0 }} initial={{ height: 0 }} transition={spring}>
            <AnimatePresence initial={false}>
              {rows.map((row) => (
                <Row key={row.id} row={row} now={now} nav={nav} />
              ))}
            </AnimatePresence>
          </motion.ul>
        )}
      </AnimatePresence>
    </section>
  );
}

export function JobsList({ groups, collapsed, onToggle, now, nav }: { groups: readonly RowGroup[]; collapsed: ReadonlySet<StageGroup>; onToggle: (group: StageGroup) => void; now: number; nav: JobsNav }) {
  return (
    <MotionConfig reducedMotion="user">
      <section aria-label="Jobs" className="min-w-0">
        {groups.map(({ group, rows, count }) => (
          <Group key={group} group={group} rows={rows} count={count} collapsed={collapsed.has(group)} onToggle={() => onToggle(group)} now={now} nav={nav} />
        ))}
      </section>
    </MotionConfig>
  );
}

/** The page read rows for one stage group, and the live feed has since moved every one of them out of it. */
export function MovedOutState() {
  const router = useRouter();
  const unfiltered = new URLSearchParams(useSearchParams());
  unfiltered.delete("stage");
  unfiltered.delete("after");
  return (
    <EmptyPane
      icon={ListIcon}
      title="No jobs match"
      body="Every job on this page moved to another stage while the page was open."
      action={
        <>
          <Button variant="outline" onClick={() => router.refresh()}>
            Reload
          </Button>
          <Button variant="ghost" render={<JobsLink href={jobsHref(unfiltered, {})} />}>
            Clear the stage filter
          </Button>
        </>
      }
    />
  );
}
