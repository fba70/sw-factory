"use client";

import { type InboxItem, inboxOf, type ItemKey } from "@factory/core";
import { createContext, type ReactNode, useContext, useState } from "react";
import { KbdHint } from "@/components/kit/kbd-hint";
import { KEYS } from "@/components/palette/shortcuts";
import { useBoard } from "../../live/board-provider";
import { useNow } from "../../live/use-now";
import { shortcutsOf } from "./inbox-meta";
import { useCan } from "./inbox-request";

/** The queue's current item, shared by the desk and the page footer's hints. Null means the first item, as the desk starts. */
const Cursor = createContext<{ key: ItemKey | null; setKey: (key: ItemKey | null) => void }>({ key: null, setKey: () => {} });

export function InboxCursor({ children }: { children: ReactNode }) {
  const [key, setKey] = useState<ItemKey | null>(null);
  return <Cursor value={{ key, setKey }}>{children}</Cursor>;
}

export const useInboxCursor = () => useContext(Cursor);

/** The board's inbox and the item the desk shows, read the same way the desk reads them. */
export function useInboxQueue(): { items: InboxItem[]; current: InboxItem | undefined; at: Date; now: number | null; readAt: number } {
  const { cards, readAt } = useBoard();
  const now = useNow();
  const at = new Date(now ?? readAt);
  const items = inboxOf(cards, at);
  const { key } = useInboxCursor();
  return { items, current: items.find((item) => item.key === key) ?? items[0], at, now, readAt };
}

function ActHints({ item, at }: { item: InboxItem; at: Date }) {
  const keys = shortcutsOf(item, useCan(item, at));
  return (
    <>
      {keys.Y ? <KbdHint label={keys.Y} shortcut={KEYS.inbox.yes} /> : null}
      {keys.N ? <KbdHint label={keys.N} shortcut={KEYS.inbox.no} /> : null}
    </>
  );
}

/** The footer's key hints for the current item: J and K only with a second item to move to, Y and N only when its card has them, nothing on an empty inbox. */
export function InboxKeys() {
  const { items, current, at } = useInboxQueue();
  if (!current) return null;
  return (
    <span className="hidden items-center gap-4 md:flex">
      {items.length > 1 ? <KbdHint shortcut={KEYS.inbox.move} /> : null}
      <KbdHint shortcut={KEYS.inbox.open} />
      <ActHints key={current.key} item={current} at={at} />
    </span>
  );
}
