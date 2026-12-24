"use client";

import { cn } from "@/lib/utils";
import { useBoard } from "../../live/board-provider";
import type { FeedStatus } from "../../live/use-event-source";

const STATUS: Record<FeedStatus, { text: string; tone: string }> = {
  live: { text: "Live", tone: "bg-success animate-pulse" },
  connecting: { text: "Connecting", tone: "bg-warning" },
  reconnecting: { text: "Reconnecting", tone: "bg-warning" },
  signed_out: { text: "Off", tone: "bg-muted-foreground/40" },
};

export function LiveStatus() {
  const { cards, status } = useBoard();
  const running = cards.filter((card) => card.live?.state === "running").length;
  const { text, tone } = STATUS[status];
  return (
    <span data-board-status={status} className="flex shrink-0 items-center gap-1.5">
      <span aria-hidden className={cn("size-1.5 rounded-full transition-colors", tone)} />
      {/* Only the connection is announced; the running count changes too often to read out. */}
      <span aria-live="polite">{text}</span>
      {running > 0 ? <span className="tabular-nums">· {running} running</span> : null}
    </span>
  );
}
