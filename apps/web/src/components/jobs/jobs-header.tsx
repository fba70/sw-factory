"use client";

import { PlusIcon } from "lucide-react";
import { LayoutGroup, MotionConfig, motion } from "motion/react";
import Link from "next/link";
import { useId } from "react";
import { focusComposer } from "@/components/palette/composer";
import { Button } from "@/components/ui/button";
import { KbdHint } from "@/components/kit/kbd-hint";
import { KEYS } from "@/components/palette/shortcuts";
import { cn } from "@/lib/utils";
import { useBoard } from "../../live/board-provider";
import { type BoardFilter, boardColumnsOf } from "./jobs-model";
import type { JobsLayout } from "./jobs-url";
import { useLiveSummary } from "./jobs-summary";
import { JobsLink } from "./keep-job";

const spring = { type: "spring", stiffness: 500, damping: 40 } as const;

const LAYOUT_LABEL: Readonly<Record<JobsLayout, string>> = { list: "List", board: "Board" };

/** devl's List/Board switch. Each side is a link, since the list's rows come from a server read. */
export function LayoutSwitch({ layout, hrefs }: { layout: JobsLayout; hrefs: Record<JobsLayout, string> }) {
  const group = useId();
  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup id={group}>
        <nav aria-label="Layout" className="flex h-8 items-center rounded-md border p-px sm:h-7">
          {(["list", "board"] as const).map((v) => (
            <JobsLink
              aria-current={layout === v ? "page" : undefined}
              className={cn(
                "relative flex h-full cursor-pointer items-center rounded-[calc(var(--radius)*0.5)] px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
                layout === v ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              href={hrefs[v]}
              key={v}
              scroll={false}
            >
              {layout === v && <motion.span className="absolute inset-0 rounded-[calc(var(--radius)*0.5)] bg-accent" layoutId="jobs-layout" transition={spring} />}
              <span className="relative">{LAYOUT_LABEL[v]}</span>
            </JobsLink>
          ))}
        </nav>
      </LayoutGroup>
    </MotionConfig>
  );
}

/**
 * Jobs are filed from Home's composer, so this goes there and focuses the task box. `labelled` keeps the words at every
 * width, as an empty state's action; it is an outline at content size there, so the header's blue button stays the page's one primary.
 */
export function NewJobButton({ labelled = false }: { labelled?: boolean }) {
  return (
    <Button aria-label={labelled ? undefined : "New job"} variant={labelled ? "outline" : "default"} size={labelled ? "default" : "sm"} render={<Link href="/" onClick={() => requestAnimationFrame(focusComposer)} />}>
      <PlusIcon />
      <span className={labelled ? undefined : "hidden md:inline"}>New job</span>
    </Button>
  );
}

/** The footer's key hints, shown only when there is something to move between: two list rows, or two board cards, as listed now. */
export function JobsHints({ layout, listRows, filter }: { layout: JobsLayout; listRows: number; filter: BoardFilter }) {
  const { cards } = useBoard();
  const initial = layout === "list" ? listRows : boardColumnsOf(cards, filter).reduce((n, column) => n + column.cards.length, 0);
  const { items } = useLiveSummary({ total: 0, listed: 0, items: initial });
  if (items < 2) return null;
  return (
    <span className="hidden items-center gap-4 lg:flex">
      <KbdHint shortcut={KEYS.jobs.move} />
      {layout === "board" ? <KbdHint shortcut={KEYS.jobs.column} /> : null}
      <KbdHint shortcut={KEYS.jobs.open} />
    </span>
  );
}
