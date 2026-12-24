"use client";

import { jobPath } from "@factory/core";
import { Maximize2Icon, XIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { JobDetail } from "@/components/job/job-detail";
import type { JobTab } from "@/components/job/job-tab";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { JobView } from "../../live/timeline";
import { useJobFeed } from "../../live/use-job-feed";

/** The job's own live feed, as on its page. The tab stays in the panel: the URL keeps only which job is open. */
export function JobPanelFeed({ job, initial, readAt }: { job: string; initial: JobView; readAt: number }) {
  const { view, status, lastInitialKey, loadOlder } = useJobFeed(job, initial);
  const [tab, setTab] = useState<JobTab>("timeline");
  return <JobDetail job={job} view={view} status={status} lastInitialKey={lastInitialKey} loadOlder={loadOlder} tab={tab} onTab={setTab} readAt={readAt} titled={false} />;
}

export function PanelMessage({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

/** Keys pressed in the panel's body scroll and act on the panel, not on the list beside it. */
export function insidePanelBody(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-panel-body]") !== null;
}

/** Narrower than this, a panel beside the list leaves too little room for its title, tabs and close button, so it opens as a sheet. */
const DESKTOP = "(min-width: 64rem)";

function subscribeDesktop(onChange: () => void) {
  const query = window.matchMedia(DESKTOP);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** The server renders the side panel; a screen below 64rem swaps it for a sheet once the client knows its width. */
export function useDesktop(): boolean {
  return useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );
}

interface PanelProps {
  job: string;
  jobKey: string | null;
  /** The job's title, which heads the panel. Null when the list does not hold the job. */
  jobTitle: string | null;
  /** The server's render of a job: `job`'s own, or the one before it, dimmed, while `job` loads. Null before the first. */
  content: ReactNode;
  pending: boolean;
  onClose: () => void;
  /** Changes each time the keyboard opens a job, which moves focus to the panel's heading. */
  focusKey: number;
  /** Called as the Full screen link leaves, before the job page's history entry. */
  onFullScreen: () => void;
}

const HEADING_CLASS = "-mx-1.5 min-w-0 truncate rounded-md px-1.5 py-0.5 text-sm font-medium focus-ring";

function Toolbar({ job, jobKey, jobTitle, onClose, onFullScreen, sheet, heading }: Pick<PanelProps, "job" | "jobKey" | "jobTitle" | "onClose" | "onFullScreen"> & { sheet: boolean; heading: RefObject<HTMLHeadingElement | null> }) {
  const title = jobTitle ?? jobKey ?? "Job";
  return (
    <div className="@container flex h-10 shrink-0 items-center gap-2 border-b ps-4 pe-2">
      {sheet ? (
        <SheetTitle ref={heading} tabIndex={-1} className={HEADING_CLASS} title={title}>
          {title}
        </SheetTitle>
      ) : (
        <h2 ref={heading} tabIndex={-1} className={HEADING_CLASS} title={title}>
          {title}
        </h2>
      )}
      {jobTitle && jobKey ? <span className="ms-1 hidden shrink-0 font-mono text-xs text-muted-foreground @lg:inline">{jobKey}</span> : null}
      <Button variant="ghost" size="sm" className="ms-auto shrink-0" title="Full screen" aria-keyshortcuts="F" render={<Link href={jobPath(job)} onClick={onFullScreen} />}>
        <Maximize2Icon aria-hidden />
        <span className="@max-lg:sr-only">Full screen</span>
        <Kbd aria-hidden className="ms-1 @max-lg:hidden">
          F
        </Kbd>
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Close panel" title="Close (Esc)" onClick={onClose}>
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}

function Body({ content, pending }: Pick<PanelProps, "content" | "pending">) {
  return (
    <div
      data-panel-body
      role="region"
      tabIndex={0}
      aria-label="Job details"
      aria-busy={pending || content === null}
      className={cn("min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-4 outline-none transition-opacity duration-150 [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", pending && content !== null && "opacity-60")}>
      {content ?? (
        <div className="flex h-24 items-center justify-center text-muted-foreground">
          <Spinner className="size-4" />
        </div>
      )}
    </div>
  );
}

export function JobPanel({ job, jobKey, jobTitle, content, pending, onClose, onFullScreen, focusKey }: PanelProps) {
  const desktop = useDesktop();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusKey > 0) heading.current?.focus({ preventScroll: true });
  }, [focusKey]);
  if (!desktop) {
    return (
      <Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
        {/* The sheet places focus itself after it opens, which would undo the effect above, so a keyboard open makes the heading its initial focus. */}
        <SheetPopup data-job-sheet="" side="right" showCloseButton={false} className="w-full max-w-xl" initialFocus={focusKey > 0 ? heading : undefined}>
          <Toolbar job={job} jobKey={jobKey} jobTitle={jobTitle} onClose={onClose} onFullScreen={onFullScreen} heading={heading} sheet />
          <Body content={content} pending={pending} />
        </SheetPopup>
      </Sheet>
    );
  }
  return (
    <aside aria-label="Job" data-panel={job} className="flex min-h-0 min-w-0 flex-col border-s bg-background">
      <Toolbar job={job} jobKey={jobKey} jobTitle={jobTitle} onClose={onClose} onFullScreen={onFullScreen} heading={heading} sheet={false} />
      <Body content={content} pending={pending} />
    </aside>
  );
}
