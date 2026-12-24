"use client";

import { useEffect } from "react";
import { documentTitle, inboxPageTitle } from "@/lib/page-title";
import { useBoard } from "../../live/board-provider";
import { badgeOf } from "../../live/use-board-feed";
import { useNow } from "../../live/use-now";

/**
 * Keeps the tab on `title` while mounted: whenever it differs from the tab, the first run included (a no-op when it
 * matches the server's metadata, a fix when the live count already moved). Unmounting writes nothing, so the next
 * page's title is never touched.
 */
export function useLiveTitle(title: string) {
  useEffect(() => {
    if (document.title !== title) document.title = title;
  }, [title]);
}

/** The Inbox tab follows its live count. A direct load or reload already has it, from the page's `generateMetadata`. */
export function InboxTitle() {
  const board = useBoard();
  const count = badgeOf(board, new Date(useNow() ?? board.readAt));
  useLiveTitle(documentTitle(inboxPageTitle(count)));
  return null;
}
