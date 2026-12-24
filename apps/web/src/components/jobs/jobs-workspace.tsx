"use client";

import { type BoardCard, JobId, jobPath, type Stage, type StageGroup } from "@factory/core";
import type { JobGroupCounts } from "@factory/db";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Board } from "@/components/board/board";
import { innermostLayer, insideLayer, isTyping, listCommandOf, useListKeys } from "@/components/kit/use-list-keys";
import { KEYS, type KeyToken, pressedKey } from "@/components/palette/shortcuts";
import { usePublishSummary } from "./jobs-summary";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useBoard } from "../../live/board-provider";
import { useNow } from "../../live/use-now";
import { insidePanelBody, JobPanel, PanelMessage } from "./job-panel";
import { JobsList, MovedOutState } from "./jobs-list";
import { type BoardFilter, boardColumnsOf, cardBeside, type ListedJob, type ListFilters, livePage, rememberCards, shownCards } from "./jobs-model";
import type { JobsNav } from "./jobs-nav";
import { markedOpened, openedHere, openJobReducer, openJobStart, panelEntryState, shownJob } from "./open-job";
import { jobsHref, type JobsLayout } from "./jobs-url";

interface WorkspaceProps {
  layout: JobsLayout;
  /** Whether the board opens with its empty stages shown, as the person last left it. */
  showEmptyStages: boolean;
  jobs: readonly ListedJob[];
  /** Each group's total over every page, as the page's read counted it. */
  counts: JobGroupCounts;
  boardFilter: BoardFilter;
  /** What the page's read filtered on, applied again to every live card. */
  filters: ListFilters;
  /** The read's snapshot (`pg_current_snapshot()::text`), which tells a job filed since from one the read saw. */
  snapshot: string;
  /** False on a page after the first, which never shows the unpaged groups or jobs filed since. */
  firstPage: boolean;
  /** The oldest paged row when later pages exist; null when this page holds every paged job. */
  boundary: { claimedAt: Date; id: string } | null;
  /** The job the request's URL opened, and the server's render of its panel. */
  selected: JobId | null;
  panel: ReactNode;
  /** False when the server's panel only explains why there is no job to show. */
  panelOk: boolean;
  /** A server action that renders the panel for a job the request did not open. */
  loadPanel: LoadPanel;
  /** The applied filters as pills, above the list or the board. */
  appliedFilters: ReactNode;
  /** Shown under the list's rows. */
  pager: ReactNode;
  /** Shown above a later page's rows, saying where the page is. */
  pageNote?: ReactNode;
  /** Shown in place of the list while it has no row, the live ones included. */
  empty: ReactNode;
}

type LoadPanel = (job: JobId) => Promise<{ ok: boolean; body: ReactNode }>;

/** Walking the list loads a panel only once the walk pauses. */
const PANEL_LOAD_DELAY_MS = 150;

const toggled = <T,>(set: ReadonlySet<T>, item: T) => {
  const next = new Set(set);
  if (next.has(item)) next.delete(item);
  else next.add(item);
  return next;
};

function usePanelKeys(job: JobId | null, fullScreen: (job: JobId) => void) {
  useEffect(() => {
    if (job === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // The narrow screen's job sheet is a layer of its own, and F still means Full screen there; a layer inside it keeps its keys.
      const inJobSheet = innermostLayer(event.target)?.hasAttribute("data-job-sheet") === true;
      if (event.defaultPrevented || event.isComposing || event.repeat || isTyping(event.target) || (insideLayer(event.target) && !inJobSheet)) return;
      if (event.shiftKey || pressedKey(KEYS.jobs.fullScreen, event) === null) return;
      event.preventDefault();
      fullScreen(job);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [job, fullScreen]);
}

const COLUMN_BY_KEY: Partial<Record<KeyToken, 1 | -1>> = { h: -1, left: -1, l: 1, right: 1 };

/** H/L and Left/Right step between the board's columns, under the same guards as J/K. */
function useColumnKeys(enabled: boolean, step: (by: 1 | -1) => void) {
  const latest = useRef(step);
  useEffect(() => {
    latest.current = step;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isTyping(event.target) || insideLayer(event.target) || insidePanelBody(event.target)) return;
      const token = event.shiftKey ? null : pressedKey(KEYS.jobs.column, event);
      const by = token === null ? undefined : COLUMN_BY_KEY[token];
      if (by === undefined) return;
      event.preventDefault();
      if (!event.repeat) latest.current(by);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}

const jobIn = (search: string) => {
  const parsed = JobId.safeParse(new URLSearchParams(search).get("job"));
  return parsed.success ? parsed.data : null;
};

/** F or the Full screen link is a person acting on this entry's panel, so Back to it focuses the heading. */
const markFullScreen = () => window.history.replaceState(markedOpened(window.history.state), "");

const cameBackToPanel = () => openedHere(window.history.state) && jobIn(window.location.search) !== null;

/**
 * The open job is `?job=` in the URL, read through the router, so a reload, a link, Back and Forward, and Next's
 * restore of a cached render all land on the job their URL names. Opening and walking write the URL through the
 * History API, which skips a server render; Next syncs useSearchParams with each write a beat later, too late to steer
 * quick key presses, so the newest write leads until the router shows it (`openJobReducer`).
 */
function useOpenJob() {
  const search = useSearchParams().toString();
  const urlJob = jobIn(search);
  const [state, dispatch] = useReducer(openJobReducer, urlJob, openJobStart);
  const [seen, setSeen] = useState(search);
  if (seen !== search) {
    setSeen(search);
    dispatch({ type: "url", search, job: urlJob });
  }
  useEffect(() => {
    const onPopState = () => dispatch({ type: "popstate", job: jobIn(window.location.search) });
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const go = useCallback((next: JobId | null, history: "push" | "replace", by: "person" | "walk" = "person") => {
    const url = jobsHref(new URLSearchParams(window.location.search), { job: next });
    dispatch({ type: "write", write: { search: new URL(url, window.location.origin).searchParams.toString(), job: next } });
    const state = panelEntryState(next, by, window.history.state);
    if (history === "push") window.history.pushState(state, "", url);
    else window.history.replaceState(state, "", url);
  }, []);
  return { shown: shownJob(state, urlJob), landed: state.landed, go };
}

type PanelLoad = { job: JobId; visit: number; ok: boolean; content: ReactNode | null };

/**
 * The panel's body for `shown`: the server's render when the request opened it, otherwise loaded once the walk pauses.
 * A failed load shows its error until the next visit to that job or "Try again", which both load it again.
 */
function usePanelContent(shown: JobId | null, selected: JobId | null, panel: ReactNode, panelOk: boolean, loadPanel: LoadPanel) {
  const [visit, setVisit] = useState({ job: shown, n: 0 });
  if (visit.job !== shown) setVisit({ job: shown, n: visit.n + 1 });
  const retry = useCallback(() => setVisit((v) => ({ ...v, n: v.n + 1 })), []);
  const [loaded, setLoaded] = useState<PanelLoad | null>(null);
  // The newest job body that loaded, from the server or a load, carried over while the next job loads.
  const [lastGood, setLastGood] = useState<ReactNode>(null);
  if (shown !== null && shown === selected && panelOk && lastGood !== panel) setLastGood(panel);
  const settled = loaded !== null && loaded.job === shown && (loaded.ok || loaded.visit === visit.n);
  useEffect(() => {
    if (shown === null || shown === selected || settled) return;
    let current = true;
    const timer = setTimeout(() => {
      loadPanel(shown).then(
        (result) => {
          if (!current) return;
          setLoaded({ job: shown, visit: visit.n, ok: result.ok, content: result.body });
          if (result.ok) setLastGood(result.body);
        },
        () => current && setLoaded({ job: shown, visit: visit.n, ok: false, content: null }),
      );
    }, PANEL_LOAD_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [shown, selected, settled, visit.n, loadPanel]);
  const loadedContent =
    loaded === null ? null : loaded.ok ? (
      loaded.content
    ) : (
      <div className="flex flex-col items-start gap-2">
        {loaded.content ?? <PanelMessage>This job could not be loaded.</PanelMessage>}
        <Button variant="outline" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  const own = shown === null ? null : shown === selected ? panel : settled ? loadedContent : null;
  return { content: own ?? lastGood ?? null, pending: shown !== null && own == null };
}

/** The board when the page was read, and every card seen since; a new read of the page starts over. */
function useLiveBoard(jobs: readonly ListedJob[], cards: readonly BoardCard[]) {
  const [memory, setMemory] = useState(() => {
    const atRead = rememberCards(new Map(), cards);
    return { jobs, cards, atRead, now: atRead };
  });
  if (memory.jobs === jobs && memory.cards === cards) return memory;
  const reread = memory.jobs !== jobs;
  const atRead = reread ? rememberCards(new Map(), cards) : memory.atRead;
  const next = { jobs, cards, atRead, now: reread ? atRead : rememberCards(memory.now, cards) };
  setMemory(next);
  return next;
}

export function JobsWorkspace({ layout, showEmptyStages, jobs, counts, boardFilter, filters, snapshot, firstPage, boundary, appliedFilters, selected, panel, panelOk, loadPanel, pager, pageNote = null, empty }: WorkspaceProps) {
  const router = useRouter();
  const { cards, readAt } = useBoard();
  const now = useNow() ?? readAt;
  const { shown, landed, go } = useOpenJob();
  const { content, pending } = usePanelContent(shown, selected, panel, panelOk, loadPanel);
  const fullScreen = useCallback(
    (job: JobId) => {
      markFullScreen();
      router.push(jobPath(job));
    },
    [router],
  );
  usePanelKeys(shown, fullScreen);

  const [collapsed, setCollapsed] = useState<ReadonlySet<StageGroup>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<Stage>>(new Set());
  const live = useLiveBoard(jobs, cards);
  const seen = live.now;
  const { groups, total, movedOut } = livePage({ rows: jobs, counts, snapshot, first: firstPage, boundary }, live, filters);
  const boardColumns = layout === "board" ? boardColumnsOf(cards, boardFilter).map((column) => shownCards(column, expanded).cards.map((card) => card.id)) : [];
  const ids = layout === "list" ? groups.filter((g) => !collapsed.has(g.group)).flatMap((g) => g.rows.map((row) => row.id)) : boardColumns.flat();
  usePublishSummary({ total, listed: groups.reduce((n, g) => n + g.rows.length, 0), items: ids.length });

  // Opening pushes, so Back closes the panel; walking and closing replace, so Back never replays the walk.
  // Back to an entry where a person opened the panel focuses its heading. Read before the first render, so the narrow
  // screen's sheet, which places its own focus as it opens, opens on the heading too. The server render has no history.
  const [focusKey, setFocusKey] = useState(() => (typeof window !== "undefined" && cameBackToPanel() ? 1 : 0));
  const open = useCallback((job: JobId) => go(job, shown === null ? "push" : "replace"), [go, shown]);
  const focusActiveRow = useRef<() => void>(() => {});
  const close = useCallback(() => {
    setFocusKey(0);
    go(null, "replace");
    focusActiveRow.current();
  }, [go]);
  const openByKey = useCallback(
    (job: JobId) => {
      setFocusKey((key) => key + 1);
      open(job);
    },
    [open],
  );
  const { activeId, setActiveId, moveTo, focusActive, getItemProps } = useListKeys({
    ids,
    onOpen: openByKey,
    onEscape: shown === null ? undefined : close,
    initialActiveId: shown,
    // Only J/K changes the open job. The list changing under it, from a collapsed group, a new page or the live feed, leaves the panel alone.
    onMove: (job) => {
      if (shown !== null) go(job, "replace", "walk");
    },
    // A held key moves once; its repeats are swallowed so the page does not scroll under the list.
    moveOnRepeat: false,
    ignore: (event) => insidePanelBody(event.target) && listCommandOf(event) !== "escape",
  });

  useEffect(() => {
    focusActiveRow.current = focusActive;
  });

  useEffect(() => {
    if (landed.job !== null) setActiveId(landed.job);
  }, [landed, setActiveId]);

  useColumnKeys(layout === "board", (by) => {
    const next = cardBeside(boardColumns, activeId, by);
    if (next !== null) moveTo(next);
  });

  const nav: JobsNav = {
    selected: shown,
    open: (job) => {
      setActiveId(job);
      open(job);
    },
    // With a panel open, the open job is the current item, whichever row the keyboard last landed on.
    itemProps: (job) => {
      const props = getItemProps(job);
      return shown === null ? props : { ...props, "aria-current": job === shown || undefined };
    },
  };

  const shownJob = shown === null ? undefined : jobs.find((job) => job.id === shown);
  const jobKey = shown === null ? null : (seen.get(shown)?.key ?? shownJob?.key ?? null);
  const jobTitle = shown === null ? null : (seen.get(shown)?.title ?? shownJob?.title ?? null);

  // Page pads its main; this page runs edge to edge and fills the window between the h-11 header and h-10 footer bands.
  return (
    <div className={cn("-mx-4 -my-8 grid h-[calc(100dvh-5.25rem)] min-h-0", shown !== null && "lg:grid-cols-[minmax(0,1fr)_min(600px,46%)]")}>
      <div className="flex min-h-0 min-w-0 flex-col">
        {appliedFilters}
        {layout === "list" ? (
          <div className="@container min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
            {groups.length > 0 ? pageNote : null}
            {groups.length > 0 ? <JobsList groups={groups} collapsed={collapsed} onToggle={(group) => setCollapsed((s) => toggled(s, group))} now={now} nav={nav} /> : null}
            {movedOut ? <MovedOutState /> : null}
            {groups.length > 0 ? pager : movedOut ? null : empty}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            <Board filter={boardFilter} initialShowEmpty={showEmptyStages} nav={nav} expansion={{ expanded, onExpand: (stage) => setExpanded((s) => new Set(s).add(stage)) }} />
          </div>
        )}
      </div>
      {shown !== null ? <JobPanel job={shown} jobKey={jobKey} jobTitle={jobTitle} content={content} pending={pending} onClose={close} onFullScreen={markFullScreen} focusKey={focusKey} /> : null}
    </div>
  );
}
