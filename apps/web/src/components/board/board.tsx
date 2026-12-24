"use client";

import type { Stage } from "@factory/core";
import { FunnelXIcon, KanbanIcon } from "lucide-react";
import { LayoutGroup, MotionConfig } from "motion/react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { EmptyPane } from "@/components/empty-pane";
import { NewJobButton } from "@/components/jobs/jobs-header";
import { type BoardFilter, boardColumnsOf } from "@/components/jobs/jobs-model";
import type { JobsNav } from "@/components/jobs/jobs-nav";
import { jobsHref } from "@/components/jobs/jobs-url";
import { BOARD_EMPTY_COOKIE, writePref } from "@/components/jobs/jobs-prefs";
import { JobsLink } from "@/components/jobs/keep-job";
import { Button } from "@/components/ui/button";
import { useBoard } from "../../live/board-provider";
import { useNow } from "../../live/use-now";
import { Column } from "./column";
import { STAGE_META } from "./stage-meta";

const EVERY_JOB: BoardFilter = { repo: null, harness: null, model: null };

const isFiltered = (filter: BoardFilter) => filter.repo !== null || filter.harness !== null || filter.model !== null;

/** Drops only the board's own filters, so the list-only ones the URL carries survive. */
function ClearBoardFilters() {
  const params = new URLSearchParams(useSearchParams().toString());
  for (const key of ["repo", "harness", "model", "after"]) params.delete(key);
  return (
    <Button variant="outline" render={<JobsLink href={jobsHref(params, { layout: "board" })} />}>
      Clear filters
    </Button>
  );
}

/** The Merged and Failed columns a person asked to see in full. The jobs page owns it so its keyboard walks the same cards. */
export interface BoardExpansion {
  expanded: ReadonlySet<Stage>;
  onExpand: (stage: Stage) => void;
}

/** Only stages that hold a job get a column; the empty ones fold into one control at the end that shows them. */
export function Board({ filter = EVERY_JOB, nav, expansion, initialShowEmpty = false }: { filter?: BoardFilter; nav?: JobsNav; expansion?: BoardExpansion; initialShowEmpty?: boolean }) {
  const { cards, movedAt, readAt } = useBoard();
  const now = useNow() ?? readAt;
  const [ownExpanded, setOwnExpanded] = useState<ReadonlySet<Stage>>(new Set());
  const [showEmpty, setShowEmpty] = useState(initialShowEmpty);
  const { expanded, onExpand } = expansion ?? { expanded: ownExpanded, onExpand: (stage: Stage) => setOwnExpanded((s) => new Set(s).add(stage)) };
  const toggleEmpty = () => {
    writePref(BOARD_EMPTY_COOKIE, showEmpty ? "hidden" : "shown");
    setShowEmpty(!showEmpty);
  };
  const columns = boardColumnsOf(cards, filter);
  const empty = columns.filter((column) => column.cards.length === 0);
  const shown = showEmpty ? columns : columns.filter((column) => column.cards.length > 0);
  const toggle =
    empty.length === 0 ? null : (
      <Button variant="ghost" size="sm" className="text-muted-foreground" aria-expanded={showEmpty} title={empty.map((column) => STAGE_META[column.stage].label).join(", ")} onClick={toggleEmpty}>
        {showEmpty ? "Hide empty stages" : `${empty.length} empty ${empty.length === 1 ? "stage" : "stages"}`}
      </Button>
    );
  if (shown.length === 0 && cards.length > 0 && isFiltered(filter)) {
    return <EmptyPane icon={FunnelXIcon} title="No jobs match these filters" body="The board has jobs, but none for this repository, harness or model." action={<ClearBoardFilters />} />;
  }
  if (shown.length === 0) {
    return <EmptyPane icon={KanbanIcon} title="No jobs on the board" body="Jobs show up here once they are filed, and move across the stages as the agent works." action={<><NewJobButton labelled />{toggle}</>} />;
  }
  return (
    <section aria-label="Board" className="flex min-h-0 min-w-0 flex-1 text-sm snap-x snap-mandatory divide-x overflow-x-auto [scrollbar-width:thin] sm:snap-none">
      <MotionConfig reducedMotion="user">
        <LayoutGroup>
          {shown.map((column) => (
            <Column key={column.stage} column={column} expanded={expanded} onExpand={onExpand} now={now} movedAt={movedAt} nav={nav} />
          ))}
        </LayoutGroup>
      </MotionConfig>
      {toggle ? <div className="flex shrink-0 items-start p-2 pt-2.5">{toggle}</div> : null}
    </section>
  );
}
