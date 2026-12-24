"use client";

import { InboxIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useBoard } from "../../live/board-provider";
import { badgeOf } from "../../live/use-board-feed";
import { useNow } from "../../live/use-now";

export function NeedsYouLink() {
  const board = useBoard();
  const count = badgeOf(board, new Date(useNow() ?? board.readAt));
  return (
    <Link
      href="/inbox"
      data-needs-you={count}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 font-medium text-xs tabular-nums outline-none transition-[background-color,border-color,color,scale] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97]",
        count > 0 ? "border-primary/24 bg-primary/8 text-primary hover:bg-primary/12 dark:border-primary/40 dark:bg-primary/20 dark:text-foreground" : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {count > 0 ? <span aria-hidden className="size-1.5 rounded-full bg-primary" /> : <InboxIcon aria-hidden className="size-3.5" />}
      {count > 0 ? `${count} need${count === 1 ? "s" : ""} you` : "Inbox clear"}
    </Link>
  );
}
