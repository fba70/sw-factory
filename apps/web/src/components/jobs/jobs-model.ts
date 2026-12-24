import { BOARD_COLUMNS, type BoardCard, boardColumnOf, harnessLine, interruptedNeedsYou, listGroupOf, newestClaimFirst, snapshotSaw, type HarnessId, type JobId, type Source, sourceOf, type Stage, StageGroup, UNPAGED_GROUPS } from "@factory/core";
import type { JobGroupCounts, JobListRow, ModelFilter } from "@factory/db";
import { type JobStatus, statusOf } from "./job-status";

/** A page row from listJobs, with the job key the list shows. */
export type ListedJob = JobListRow & { key: string };

export interface ListRow {
  id: JobId;
  key: string;
  title: string;
  agent: string;
  stage: Stage;
  archived: boolean;
  /** Interrupted and waiting on the owner: listed under Needs you. */
  interrupted: boolean;
  claimedAt: Date;
  lastActivityAt: Date;
  status: JobStatus | null;
  live: boolean;
  /** Failed because a person stopped it: no error, so it takes the neutral tone. */
  stopped: boolean;
}

/** What needs the owner first, then work in flight, then the finished: STAGE_GROUPS's order. */
export const LIST_GROUPS: readonly StageGroup[] = StageGroup.options;

/** The board feed is live and the page read is not, so a job still on the board takes its stage and status from its card. Last activity only moves forward, so the later of the two wins: a card the feed sent before the read never pulls it back. */
export function listRowOf(job: ListedJob, card: BoardCard | undefined): ListRow {
  return {
    id: job.id,
    key: job.key,
    title: job.title,
    agent: harnessLine(job),
    stage: card?.stage ?? job.stage,
    archived: job.archivedAt !== null,
    interrupted: card ? interruptedNeedsYou(card.attention) : job.interrupted,
    claimedAt: job.claimedAt,
    lastActivityAt: card && card.lastActivityAt > job.lastActivityAt ? card.lastActivityAt : job.lastActivityAt,
    status: card ? statusOf(card) : null,
    live: card?.live?.state === "running",
    stopped: (card?.stage ?? job.stage) === "failed" && card?.stageCause === "stop",
  };
}

/**
 * Every card seen since the page was read. A card can leave the board while its job stays on the page, and the page
 * read is older than the card, so the row keeps the last card instead of jumping back to the page's stage.
 */
export function rememberCards(seen: ReadonlyMap<JobId, BoardCard>, cards: readonly BoardCard[]): ReadonlyMap<JobId, BoardCard> {
  if (cards.every((card) => seen.get(card.id) === card)) return seen;
  const next = new Map(seen);
  for (const card of cards) next.set(card.id, card);
  return next;
}

export interface RowGroup {
  group: StageGroup;
  rows: ListRow[];
  /** Every job in the group over all pages: the read's count, kept true by what the live feed has shown since. */
  count: number;
}

/** What the page's read filtered on, applied again to every live card. */
export interface ListFilters {
  group: StageGroup | null;
  repo: string | null;
  harness: HarnessId | null;
  model: ModelFilter | null;
  source: Source | null;
  /** The window on the last activity, as `[from, to)`. `to` is null for a preset, which runs up to now. */
  period: { from: Date; to: Date | null } | null;
}

/** One read of the page: its rows, each group's total, the snapshot both came from, and whether it is the first page. */
export interface PageRead {
  rows: readonly ListedJob[];
  counts: JobGroupCounts;
  snapshot: string;
  first: boolean;
  /**
   * The oldest paged row when later pages exist: the first page's window ends there. Null when this page holds every
   * paged job, so any paged job that comes to match belongs on it.
   */
  boundary: { claimedAt: Date; id: string } | null;
}

/** The board as the page knows it: each job's card when the page was read, and the newest card since. */
export interface LiveBoard {
  atRead: ReadonlyMap<JobId, BoardCard>;
  now: ReadonlyMap<JobId, BoardCard>;
}

const modelMatches = (model: string | null, filter: ModelFilter | null) => filter === null || (filter.kind === "default" ? model === null : model === filter.model);

/** A card the page never read, as a row the list can show. */
const listedOf = (card: BoardCard): ListedJob => ({ id: card.id, key: card.key, title: card.title, repo: card.repo, harness: card.harness, model: card.model ?? null, stage: card.stage, archivedAt: null, interrupted: interruptedNeedsYou(card.attention), claimedAt: card.claimedAt, lastActivityAt: card.lastActivityAt, spend: card.spend });

/** The server's filters, as `jobListQuery` applies them, on one row: everything but the stage group. */
function matchesFilters(row: ListRow, job: ListedJob, filters: ListFilters): boolean {
  const { period } = filters;
  const at = row.lastActivityAt.getTime();
  return (
    (filters.repo === null || job.repo === filters.repo) &&
    (filters.harness === null || job.harness === filters.harness) &&
    modelMatches(job.model, filters.model) &&
    (filters.source === null || sourceOf(job.id) === filters.source) &&
    (period === null || (at >= period.from.getTime() && (period.to === null || at < period.to.getTime())))
  );
}

const isUnpaged = (group: StageGroup) => UNPAGED_GROUPS.includes(group);

/**
 * The live first page: what the server would return if the page were read again now, worked out on the client from
 * the same rules.
 *
 * - Membership. A job is listed when it matches the filters (the period on its last activity, with the server's
 *   bounds), and either its group is unpaged (Needs you, Failed: every matching job, on the first page only), or its
 *   group pages and the read listed it, or, on the first page, its claim sorts inside the page's window (`boundary`)
 *   or the read's snapshot never saw its claim (filed since).
 * - Order. Each group sorts with `newestClaimFirst`, the keys `jobListQuery` sorts by.
 * - Counts. An unpaged group counts its rows. A paged group counts the read's total, plus jobs that joined it since and
 *   minus jobs that left it, among the jobs whose state at the read the page knows (a row it read, or a card the board
 *   held then).
 *
 * `total` is every matching job over all pages, the groups' counts summed, for the footer.
 *
 * `movedOut` marks a stage-filtered page whose every read row left because its job moved to a group the filter
 * excludes. A list emptied any other way (a period that ended, a page boundary) is not "moved out".
 */
export function livePage(read: PageRead, board: LiveBoard, filters: ListFilters): { groups: RowGroup[]; total: number; movedOut: boolean } {
  const readById = new Map(read.rows.map((job) => [job.id, job] as const));
  const rows = new Map<StageGroup, ListRow[]>();
  const delta = new Map<StageGroup, number>();
  const shift = (group: StageGroup, by: 1 | -1) => delta.set(group, (delta.get(group) ?? 0) + by);
  const inGroup = (group: StageGroup) => filters.group === null || filters.group === group;
  const inWindow = (job: ListedJob) => read.boundary === null || newestClaimFirst(job, read.boundary) <= 0;
  let leftByStage = 0;

  for (const id of new Set([...readById.keys(), ...board.now.keys()])) {
    const card = board.now.get(id);
    const job = readById.get(id) ?? (card ? listedOf(card) : undefined);
    if (!job) continue;
    const row = listRowOf(job, card);
    const group = listGroupOf(row);
    const counted = matchesFilters(row, job, filters) && inGroup(group);
    const claimTx = card?.claimTx ?? null;
    const filedSince = !readById.has(id) && claimTx !== null && read.snapshot !== "" && !snapshotSaw(read.snapshot, claimTx);

    // Where the read counted this job, when the page can know it: a row it read (counted where it was read), or a card
    // the board held at the read (counted where that card was, if it matched the filters then).
    const readJob = readById.get(id);
    const thenCard = readJob || filedSince ? undefined : board.atRead.get(id);
    const thenRow = readJob ? listRowOf(readJob, undefined) : thenCard ? listRowOf(listedOf(thenCard), thenCard) : undefined;
    const thenGroup = thenRow ? listGroupOf(thenRow) : null;
    const countedThen = thenRow !== undefined && thenGroup !== null && (readJob !== undefined || (matchesFilters(thenRow, job, filters) && inGroup(thenGroup)));
    const known = thenRow !== undefined || filedSince;
    if (known) {
      if (countedThen && thenGroup !== null && !isUnpaged(thenGroup)) shift(thenGroup, -1);
      if (counted && !isUnpaged(group)) shift(group, 1);
    }

    const listed = counted && (isUnpaged(group) ? read.first : readById.has(id) || (read.first && (filedSince || inWindow(job))));
    if (readJob && !inGroup(group)) leftByStage++;
    if (listed) rows.set(group, [...(rows.get(group) ?? []), row]);
  }

  const countOf = (group: StageGroup, listed: number) => {
    if (!inGroup(group)) return 0;
    if (isUnpaged(group)) return read.first ? listed : read.counts[group];
    return Math.max(listed, read.counts[group] + (delta.get(group) ?? 0));
  };
  let total = 0;
  const groups = LIST_GROUPS.flatMap((group) => {
    const listed = (rows.get(group) ?? []).sort(newestClaimFirst);
    const count = countOf(group, listed.length);
    total += count;
    return listed.length === 0 ? [] : [{ group, rows: listed, count }];
  });
  return { groups, total, movedOut: filters.group !== null && read.rows.length > 0 && groups.length === 0 && leftByStage === read.rows.length };
}

export interface BoardFilter {
  repo: string | null;
  harness: HarnessId | null;
  model: ModelFilter | null;
}

export interface BoardColumn {
  stage: Stage;
  cards: BoardCard[];
}

const queuedOldestFirst = (stage: Stage, newestFirst: BoardCard[]) => (stage === "queued" ? [...newestFirst].reverse() : newestFirst);

/** One column per stage, with an interrupted job under Needs you (`boardColumnOf`). Failed shows only while it holds a job. */
export function boardColumnsOf(cards: readonly BoardCard[], filter: BoardFilter): BoardColumn[] {
  const shown = cards.filter((card) => (filter.repo === null || card.repo === filter.repo) && (filter.harness === null || card.harness === filter.harness) && modelMatches(card.model ?? null, filter.model));
  return BOARD_COLUMNS.map((stage) => ({ stage, cards: queuedOldestFirst(stage, shown.filter((card) => boardColumnOf(card) === stage)) })).filter((column) => column.stage !== "failed" || column.cards.length > 0);
}

/** Merged and Failed show their newest cards until "Show all". */
export const TERMINAL_LIMIT = 20;
const TERMINAL: ReadonlySet<Stage> = new Set(["merged", "failed"]);

export function shownCards(column: BoardColumn, expanded: ReadonlySet<Stage>): { cards: BoardCard[]; hidden: number } {
  if (!TERMINAL.has(column.stage) || expanded.has(column.stage) || column.cards.length <= TERMINAL_LIMIT) return { cards: column.cards, hidden: 0 };
  return { cards: column.cards.slice(0, TERMINAL_LIMIT), hidden: column.cards.length - TERMINAL_LIMIT };
}

/**
 * The card H/L or Left/Right lands on: the nearest column that way holding a card, at the same row or its last row.
 * Null at the edge, or when the active card is not on the board.
 */
export function cardBeside(columns: readonly (readonly JobId[])[], active: JobId | null, by: 1 | -1): JobId | null {
  if (active === null) return columns.find((column) => column.length > 0)?.[0] ?? null;
  const at = columns.findIndex((column) => column.includes(active));
  if (at === -1) return null;
  const row = columns[at]!.indexOf(active);
  for (let i = at + by; i >= 0 && i < columns.length; i += by) {
    const column = columns[i]!;
    if (column.length > 0) return column[Math.min(row, column.length - 1)] ?? null;
  }
  return null;
}
