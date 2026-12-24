"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { JobDetail } from "@/components/job/job-detail";
import type { JobTab } from "@/components/job/job-tab";
import type { JobView } from "../../../../live/timeline";
import { useJobFeed } from "../../../../live/use-job-feed";

/** How close to the end of the page still counts as reading the tail. */
const TAIL_PX = 120;

/**
 * Keeps the window on the newest row, but only for a reader who scrolled down to the tail. The page opens at the top,
 * where the header and the next action are, and a page that does not scroll yet has nothing to follow.
 */
function useFollowTail(newest: string, following: boolean) {
  const atTail = useRef(false);
  const place = useRef(0);
  const follow = useRef(following);
  useLayoutEffect(() => {
    follow.current = following;
    if (following) window.scrollTo({ top: atTail.current ? document.documentElement.scrollHeight : place.current });
  }, [following]);
  useEffect(() => {
    const onScroll = () => {
      if (!follow.current) return;
      atTail.current = window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - TAIL_PX;
      place.current = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    // A reader at the tail stays there through any layout change, not only new rows: the working loader, an expanding row or a resized window.
    const pin = () => {
      if (follow.current && atTail.current) window.scrollTo({ top: document.documentElement.scrollHeight });
    };
    const resized = new ResizeObserver(pin);
    resized.observe(document.body);
    window.addEventListener("resize", pin);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", pin);
      resized.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    if (follow.current && atTail.current) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [newest]);
}

function useTab(initial: JobTab): [JobTab, (tab: JobTab) => void] {
  const [tab, setTab] = useState(initial);
  const choose = useCallback((next: JobTab) => {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "timeline") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", url);
  }, []);
  return [tab, choose];
}

/** Every tab spans the page. The review sticks its toolbar and tree under the page header (h-11) and above the footer (h-10). */
const FRAME = "flex w-full flex-col [--review-bottom:2.5rem] [--review-top:2.75rem]";

export function JobLive({ job, initial, initialTab, readAt }: { job: string; initial: JobView; initialTab: JobTab; readAt: number }) {
  const { view, status, lastInitialKey, loadOlder } = useJobFeed(job, initial);
  const [tab, setTab] = useTab(initialTab);
  useFollowTail(view.items.at(-1)?.key ?? "", tab === "timeline");
  return (
    <div className={FRAME}>
      <JobDetail job={job} view={view} status={status} lastInitialKey={lastInitialKey} loadOlder={loadOlder} tab={tab} onTab={setTab} readAt={readAt} />
    </div>
  );
}
