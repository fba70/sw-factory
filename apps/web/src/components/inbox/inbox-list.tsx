"use client";

import type { InboxItem, ItemKey } from "@factory/core";
import { AnimatePresence, LayoutGroup, motion, MotionConfig, useReducedMotion } from "motion/react";
import { type FocusEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { insideLayer, isTyping, useListKeys } from "../kit/use-list-keys";
import { KEYS, pressedKey } from "../palette/shortcuts";
import { useInboxCursor, useInboxQueue } from "./inbox-keys";
import { formatAge } from "../../live/format";
import { reasonOf, TONE_TINT, toneOf } from "./inbox-meta";
import { type Drafts, InboxRequest } from "./inbox-request";
import { InboxZero } from "./inbox-zero";

/** The match on the current card. A card animating out stays mounted but inert, so it never takes a key. */
function onCurrentCard<T extends Element>(root: HTMLElement, selector: string): T | undefined {
  return [...root.querySelectorAll<T>(selector)].find((element) => !element.closest("[inert]"));
}

/** Y and N press the current card's button that carries that key, as on devl's go-no-go. */
function pressShortcut(root: HTMLElement, key: string): boolean {
  const button = onCurrentCard<HTMLButtonElement>(root, `[aria-keyshortcuts="${key}"]:not(:disabled)`);
  if (!button) return false;
  button.click();
  return true;
}

/**
 * devl's triage desk as the Inbox: a counted header, the queue as chips (most urgent first), the current item's card,
 * and a footer with Later and the item's own buttons. J/K walk the queue, Enter opens the job, Y and N act.
 */
/** Past this many chips the rest fold into "+N more", so a crowded queue stays one or two rows. */
export const CHIP_LIMIT = 12;

/**
 * The chips to show: the most urgent, the first item of every kind (so a failure behind sixty questions still shows), and
 * the current item wherever it sits, unless the person asked for all. `foldable` is how many the folded row hides.
 */
export function shownChips<T extends { key: string; kind: string }>(items: readonly T[], current: string | null, all: boolean): { shown: T[]; folded: number; foldable: number } {
  if (items.length <= CHIP_LIMIT) return { shown: [...items], folded: 0, foldable: 0 };
  const firstOfKind = new Set(items.filter((item, i) => items.findIndex((other) => other.kind === item.kind) === i).map((item) => item.key));
  const folded = items.filter((item, i) => i < CHIP_LIMIT || firstOfKind.has(item.key) || item.key === current);
  const foldable = items.length - folded.length;
  return all ? { shown: [...items], folded: 0, foldable } : { shown: folded, folded: foldable, foldable };
}

const itemInUrl = () => new URLSearchParams(window.location.search).get("item");

/**
 * The current item lives in `?item=`, written with the History API, so Back from a job lands on the item that opened it.
 * `initialItem` is the request's, which the server render starts from.
 */
function useItemInUrl(currentKey: string | null, first: string | undefined) {
  useEffect(() => {
    const wanted = currentKey === null || currentKey === first ? null : currentKey;
    if (itemInUrl() === wanted) return;
    const params = new URLSearchParams(window.location.search);
    if (wanted === null) params.delete("item");
    else params.set("item", wanted);
    const query = params.toString();
    window.history.replaceState(window.history.state, "", query ? `?${query}` : window.location.pathname);
  }, [currentKey, first]);
}

export function InboxList({ initialItem = null }: { initialItem?: string | null }) {
  const { items, at, now, readAt } = useInboxQueue();
  const ids = items.map((item) => item.key);
  const [allChips, setAllChips] = useState(false);
  // Back restores the page from the router's cache, rendered for the request before `?item=` was written, so the browser's URL wins.
  const [startItem] = useState(() => (typeof window === "undefined" ? initialItem : (itemInUrl() ?? initialItem)));
  const reduce = useReducedMotion() ?? false;
  const uid = useId();
  const root = useRef<HTMLElement>(null);
  const store = useRef(new Map<string, string>());
  const drafts: Drafts = { get: (key) => store.current.get(key), set: (key, text) => void store.current.set(key, text) };

  const { activeId, getItemProps, setActiveId } = useListKeys({
    ids,
    initialActiveId: (startItem as ItemKey | null) ?? ids[0] ?? null,
    // The card's title link opens the job, so Enter goes through the same client navigation as a click.
    onOpen: () => openCurrent(),
    // Later sends the item to the back of the queue, and J is Later, so both go round from the last item to the first.
    wrap: true,
  });
  if (activeId === null && ids[0] !== undefined) setActiveId(ids[0]);
  const current: InboxItem | undefined = items.find((item) => item.key === activeId) ?? items[0];
  const index = current ? ids.indexOf(current.key) : -1;
  const { setKey } = useInboxCursor();
  const currentKey = current?.key ?? null;
  useEffect(() => setKey(currentKey), [setKey, currentKey]);
  useItemInUrl(currentKey, ids[0]);

  // An action that takes the current item out of the queue unmounts the button that had focus. Focus then goes to the
  // desk, or to the inbox-zero title once the queue empties, so the keyboard keeps its place instead of falling to the page.
  const desk = useRef<HTMLElement>(null);
  const hadFocus = useRef(false);
  useEffect(() => {
    // A press outside the inbox means the person moved on, so a later change in the queue leaves focus alone.
    const onPointerDown = (event: PointerEvent) => {
      const inside = [root.current, desk.current].some((element) => element?.contains(event.target as Node));
      if (!inside) hadFocus.current = false;
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);
  useEffect(() => {
    if (!hadFocus.current) return;
    // The focused chip or card button may still be on screen, animating out with its item, so "lost" includes focus on a leaving item.
    const active = document.activeElement;
    const owner = active?.closest<HTMLElement>("[data-item],[data-request]");
    const ownerKey = owner?.dataset.item ?? owner?.dataset.request;
    const leaving = ownerKey !== undefined && !ids.includes(ownerKey as ItemKey);
    const lost = active === null || active === document.body || !active.isConnected || active.closest("[inert]") !== null || leaving;
    if (!lost) return;
    const target = root.current ?? desk.current?.querySelector<HTMLElement>("[data-inbox-zero-title]");
    target?.focus({ preventScroll: true });
  });

  // The card enters from the side the person moved toward; a card that left the queue exits upward.
  const [shown, setShown] = useState<{ key: ItemKey | null; dir: 1 | -1 }>({ key: current?.key ?? null, dir: 1 });
  if ((current?.key ?? null) !== shown.key) {
    const was = shown.key === null ? -1 : ids.indexOf(shown.key);
    setShown({ key: current?.key ?? null, dir: was !== -1 && index < was ? -1 : 1 });
  }

  // Once this page saw items, emptying the queue earns devl's paper plane. An inbox that was already empty opens on the clear sky.
  const [sawItems, setSawItems] = useState(items.length > 0);
  if (!sawItems && items.length > 0) setSawItems(true);

  // Y and N listen where J, K and Enter do, so the advertised keys work before anything on the desk has focus.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isTyping(event.target) || insideLayer(event.target) || !root.current) return;
      const key = pressedKey(KEYS.inbox.yes, event) ? "Y" : pressedKey(KEYS.inbox.no, event) ? "N" : null;
      if (key !== null && pressShortcut(root.current, key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openCurrent = () => (root.current ? onCurrentCard<HTMLAnchorElement>(root.current, "article h3 a")?.click() : undefined);

  const later = () => {
    if (items.length < 2) return;
    setActiveId(ids[(index + 1) % ids.length] ?? null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.defaultPrevented) return;
    if (event.key === "Escape" && isTyping(event.target)) {
      event.preventDefault();
      (event.target as HTMLElement).blur();
      root.current?.focus();
      return;
    }
  };

  // A blur with nowhere to go is the focused button leaving with its card; a blur to somewhere else is the person moving on.
  const trackFocus = {
    onFocus: () => void (hadFocus.current = true),
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget as Node)) hadFocus.current = false;
    },
  };

  if (items.length === 0) {
    return (
      <section aria-label="Inbox items" className="flex justify-center md:mt-10" ref={desk} {...trackFocus}>
        <InboxZero celebrate={sawItems} />
      </section>
    );
  }

  const chips = shownChips(items, current?.key ?? null, allChips);

  const oldest = items.reduce((min, item) => Math.min(min, item.since.getTime()), Number.POSITIVE_INFINITY);
  const spring = reduce ? { duration: 0 } : { type: "spring" as const, stiffness: 380, damping: 32 };

  return (
    <MotionConfig reducedMotion="user">
      <section
        aria-label="Inbox items"
        className="group/review w-full max-w-[460px] self-center rounded-xl border bg-card text-card-foreground shadow-xs/5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background md:mt-10 lg:max-w-[560px]"
        onKeyDown={onKeyDown}
        ref={root}
        tabIndex={-1}
        {...trackFocus}
      >
        <div className="flex items-center justify-between gap-3 px-4 pt-4">
          <h2 className="font-medium text-sm">Needs you</h2>
          <p className="text-muted-foreground text-xs tabular-nums">
            {items.length} need you · oldest {formatAge((now ?? readAt) - oldest)}
          </p>
        </div>

        <LayoutGroup id={uid}>
          <ol aria-label="Queue, most urgent first" className="flex min-h-6 flex-wrap items-center gap-1 px-4 pt-2.5">
            <AnimatePresence initial={false} mode="popLayout">
              {chips.shown.map((item) => {
                const active = item.key === current?.key;
                const tone = toneOf(item);
                const props = getItemProps(item.key);
                return (
                  <motion.li
                    animate={{ opacity: 1, scale: 1 }}
                    className={cn("flex h-6 items-center rounded-full text-[11px] max-sm:h-8", active ? "bg-muted text-foreground ring-1 ring-border ring-inset" : "text-muted-foreground")}
                    data-item={item.key}
                    data-kind={item.kind}
                    exit={{ opacity: 0, scale: 0.8 }}
                    initial={{ opacity: 0, scale: 0.8 }}
                    key={item.key}
                    layout
                    title={`${reasonOf(item)} · ${item.card.title}`}
                    transition={spring}
                  >
                    <button
                      ref={props.ref}
                      type="button"
                      aria-current={active || undefined}
                      aria-label={`Details for ${item.card.title}`}
                      data-active={active || undefined}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setActiveId(item.key)}
                      onKeyDown={(event) => {
                        // A chip is already the current item once it has focus, so Enter opens its job rather than clicking it again.
                        if (event.key !== "Enter" || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                        event.preventDefault();
                        if (active) openCurrent();
                        else setActiveId(item.key);
                      }}
                      className={cn("flex h-full scroll-mt-12 scroll-mb-12 items-center gap-1.5 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring", active && "pr-2 pl-0.5")}
                    >
                      <motion.span className={cn("rounded-full px-1.5 py-px font-medium font-mono tabular-nums", TONE_TINT[tone])} layout="position" transition={spring}>
                        {formatAge((now ?? readAt) - item.since.getTime())}
                      </motion.span>
                      {active ? (
                        <motion.span className="max-w-32 truncate" layout="position" transition={spring}>
                          {reasonOf(item)}
                        </motion.span>
                      ) : null}
                    </button>
                    <span className="sr-only">
                      {active ? "" : `${reasonOf(item)}, `}
                      {item.card.title}, {item.card.repo}
                    </span>
                  </motion.li>
                );
              })}
            </AnimatePresence>
            {chips.foldable > 0 ? (
              <li className="flex h-6 items-center max-sm:h-8">
                <button
                  type="button"
                  aria-expanded={allChips}
                  aria-label={allChips ? "Show fewer items" : `Show ${chips.foldable} more items`}
                  onClick={() => setAllChips((all) => !all)}
                  className="h-full rounded-full px-1.5 text-[11px] text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {allChips ? "Show fewer" : `+${chips.foldable} more`}
                </button>
              </li>
            ) : null}
          </ol>
        </LayoutGroup>

        <div className="relative">
          <AnimatePresence custom={shown.dir} initial={false} mode="popLayout">
            {current ? <InboxRequest key={current.key} item={current} now={now} at={at} drafts={drafts} onLater={items.length > 1 ? later : undefined} reduce={reduce} dir={shown.dir} /> : null}
          </AnimatePresence>
        </div>
      </section>
    </MotionConfig>
  );
}
