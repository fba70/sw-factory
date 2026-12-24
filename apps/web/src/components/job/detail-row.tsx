"use client";

import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible";

/** One hairline row of the job's details: a label and a one-line summary that open the detail under it. The panel stays mounted, so its content is in the server HTML. */
export function DetailRow({ label, summary, defaultOpen = false, children }: { label: string; summary: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <Collapsible defaultOpen={defaultOpen}>
        <CollapsibleTrigger className="group/detail flex h-9 w-full min-w-0 items-center gap-2 px-3 text-left text-[13px] focus-ring-inset transition-colors hover:bg-accent/50 focus-visible:bg-accent/50">
          <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-data-[panel-open]/detail:rotate-90" />
          <span className="shrink-0 font-medium">{label}</span>
          <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">{summary}</span>
        </CollapsibleTrigger>
        <CollapsiblePanel keepMounted>
          <div className="px-3 pt-0.5 pb-3 ps-8.5 text-[13px]">{children}</div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
