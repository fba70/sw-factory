"use client";

import { useSyncExternalStore } from "react";
import { formatClock, formatDate, formatDateTime, formatFullTime } from "@/live/format";

const noSubscription = () => () => {};

const formats = {
  clock: (at: Date) => formatClock(at),
  date: (at: Date) => formatDate(at),
  when: (at: Date) => formatDateTime(at, new Date()),
};

/** An absolute time in the viewer's zone, which only the browser knows: blank in the server HTML, the full time and zone on hover. */
export function LocalTime({ iso, format = "when", className }: { iso: string; format?: keyof typeof formats; className?: string }) {
  const inBrowser = useSyncExternalStore(noSubscription, () => true, () => false);
  const date = new Date(iso);
  return (
    <time dateTime={iso} title={inBrowser ? formatFullTime(date) : undefined} className={className}>
      {inBrowser ? formats[format](date) : ""}
    </time>
  );
}
