import type { JobId } from "@factory/core";

/** A URL the workspace wrote itself, as its query string, and the job it names. */
export interface Write {
  search: string;
  job: JobId | null;
}

/**
 * The workspace's own URL writes that the router has not shown yet, newest last, and the job a URL landed on.
 * `landed` is a fresh object on each landing, so landing twice on one job still counts.
 */
export interface OpenJobState {
  writes: readonly Write[];
  landed: { job: JobId | null };
}

export type OpenJobEvent = { type: "write"; write: Write } | { type: "url"; search: string; job: JobId | null } | { type: "popstate"; job: JobId | null };

export const openJobStart = (job: JobId | null): OpenJobState => ({ writes: [], landed: { job } });

/**
 * The router shows the workspace's writes in order, a beat late. A URL that is one of them settles it and every older
 * one. Any other URL is a navigation the workspace did not make, such as a filter, a page or Back, so it lands on the
 * job it names and drops the writes still pending.
 */
export function openJobReducer(state: OpenJobState, event: OpenJobEvent): OpenJobState {
  switch (event.type) {
    case "write":
      return { ...state, writes: [...state.writes, event.write] };
    case "url": {
      const at = state.writes.findIndex((write) => write.search === event.search);
      if (at !== -1) return { ...state, writes: state.writes.slice(at + 1) };
      return { writes: [], landed: { job: event.job } };
    }
    case "popstate":
      return { writes: [], landed: { job: event.job } };
  }
}

/** The open job: the newest write the router has not shown yet, or else the URL's. */
export function shownJob(state: OpenJobState, urlJob: JobId | null): JobId | null {
  const newest = state.writes.at(-1);
  return newest === undefined ? urlJob : newest.job;
}

const PANEL_OPENED = "jobsPanelOpened";

/**
 * Whether a person opened the panel on this history entry, by a click, Enter or F. Back to such an entry from the job
 * page focuses the panel heading, as a keyboard open does. An entry a link or a fresh visit opened carries no mark.
 */
export const openedHere = (state: unknown): boolean => (state as Record<string, unknown> | null)?.[PANEL_OPENED] === true;

/** History state with this entry marked opened by a person, keeping Next's own keys. */
export const markedOpened = (state: unknown): Record<string, unknown> => ({ ...(state as Record<string, unknown> | null), [PANEL_OPENED]: true });

/**
 * The state the workspace writes with `?job=`. Closing drops the mark. A person's open marks the entry; a J/K walk
 * keeps whatever the entry had, so walking from a linked panel does not mark it.
 */
export function panelEntryState(next: JobId | null, by: "person" | "walk", current: unknown): Record<string, unknown> | null {
  if (next === null) return null;
  return by === "person" || openedHere(current) ? markedOpened(null) : null;
}
