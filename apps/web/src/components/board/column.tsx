"use client";

import type { JobId, Stage } from "@factory/core";
import { AnimatePresence } from "motion/react";
import type { BoardColumn } from "@/components/jobs/jobs-model";
import { shownCards } from "@/components/jobs/jobs-model";
import type { JobsNav } from "@/components/jobs/jobs-nav";
import { cn } from "@/lib/utils";
import { BoardCard } from "./board-card";
import { failedToneOf, STAGE_META } from "./stage-meta";

export function Column({ column, expanded, onExpand, now, movedAt, nav }: { column: BoardColumn; expanded: ReadonlySet<Stage>; onExpand: (stage: Stage) => void; now: number; movedAt: ReadonlyMap<JobId, number>; nav: JobsNav | undefined }) {
  const { stage } = column;
  const { cards, hidden } = shownCards(column, expanded);
  const meta = STAGE_META[stage];
  return (
    <section data-column={stage} aria-label={meta.label} className="flex min-h-0 w-[85%] shrink-0 snap-start flex-col gap-1.5 p-2 sm:w-auto sm:min-w-64 sm:max-w-sm sm:flex-1 sm:basis-0">
      <header className="flex h-8 shrink-0 items-center gap-2 px-2">
        <meta.icon aria-hidden className={cn("size-3.5", stage === "failed" ? failedToneOf(column.cards.map((card) => card.stageCause === "stop")) : meta.tone)} />
        <h2 className="font-medium">{meta.label}</h2>
        <span className="text-muted-foreground text-xs tabular-nums">{column.cards.length}</span>
      </header>
      {column.cards.length === 0 ? <p className="px-2 text-faint-foreground text-xs">No jobs</p> : null}
      {/* popLayout takes a leaving card out of flow; `relative` keeps it inside the column instead of widening the page. */}
      <ul className="relative -m-2 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-y-contain p-2 [scrollbar-width:thin]">
        <AnimatePresence initial={false} mode="popLayout">
          {cards.map((card) => (
            <BoardCard key={card.id} card={card} now={now} movedAt={movedAt.get(card.id)} nav={nav} />
          ))}
        </AnimatePresence>
        {hidden > 0 ? (
          <li>
            <button type="button" onClick={() => onExpand(stage)} className="w-full rounded-md py-1.5 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground">
              Show all {column.cards.length}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
