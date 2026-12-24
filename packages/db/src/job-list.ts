import { type HarnessId, type JobId, type JobListCursor, type JobSpend, NO_JOB_SPEND, type Period, type RepoFullName, type Source, type Stage, STAGE_GROUPS, StageGroup, UNPAGED_GROUPS } from "@factory/core";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { Db, Queryable } from "./pool";
import { jobs } from "./schema";
import { jobSpends } from "./spend";

export type ModelFilter = { kind: "default" } | { kind: "named"; model: string };

export interface JobListFilter {
  group: StageGroup | null;
  repo: RepoFullName | null;
  harness: HarnessId | null;
  model: ModelFilter | null;
  source: Source | null;
  activity: Period | null;
}

export const NO_JOB_FILTER: JobListFilter = { group: null, repo: null, harness: null, model: null, source: null, activity: null };

export interface JobListRow {
  id: JobId;
  title: string;
  repo: RepoFullName;
  harness: HarnessId;
  model: string | null;
  stage: Stage;
  archivedAt: Date | null;
  /** Interrupted and waiting on the owner, so listed under Needs you though its stage is active. */
  interrupted: boolean;
  claimedAt: Date;
  lastActivityAt: Date;
  spend: JobSpend;
}

export interface JobListPage {
  rows: JobListRow[];
  next: JobListCursor | null;
}

/**
 * A job's last activity: the later of its last stage move and its newest turn request, start or end. The jobs list
 * filters its period on it and the board card carries it, from this one expression, so the live list filters a card
 * exactly as a reload would. `job` names the jobs row in the surrounding query.
 */
export const lastActivityOf = (job: SQL) => sql<Date>`greatest(${job}.stage_at, ${job}.turn_activity_at)`;

const lastActivityAt = lastActivityOf(sql`"jobs"`).mapWith(jobs.stageAt);

const claimedUs = sql<string>`(extract(epoch from ${jobs.claimedAt}) * 1000000)::bigint::text`;

const when = <T>(value: T | null, condition: (value: T) => SQL | undefined) => (value === null ? undefined : condition(value));

const ACTIVE_STAGES = [...STAGE_GROUPS.active.stages];

/**
 * core's `interruptedNeedsYou` in SQL, over `attentionOf`'s rule: an active-stage job with no stop asked and no driver,
 * whose newest turn of the current attempt ended interrupted. The jobs list puts it under Needs you.
 */
const interruptedSql = sql<boolean>`coalesce(${inArray(jobs.stage, ACTIVE_STAGES)} and ${jobs.stopRequestedAt} is null and ${jobs.driver} is null and (select t.outcome from turns t where t.job = "jobs".id and t.attempt = "jobs".attempt order by t.n desc limit 1) = 'interrupted', false)`;

function inGroup(group: StageGroup): SQL | undefined {
  const archived = STAGE_GROUPS[group].archived ? isNotNull(jobs.archivedAt) : isNull(jobs.archivedAt);
  const inStages = inArray(jobs.stage, [...STAGE_GROUPS[group].stages]);
  if (group === "waiting") return and(or(inStages, interruptedSql), archived);
  if (group === "active") return and(inStages, sql`not ${interruptedSql}`, archived);
  return and(inStages, archived);
}

const cursorKey = ({ claimedUs, id }: JobListCursor) => sql`(timestamptz 'epoch' + ${claimedUs}::bigint * interval '1 microsecond', ${id})`;

function whereOf(filter: JobListFilter, after: JobListCursor | null, groups: readonly StageGroup[] | null = null, from: JobListCursor | null = null): SQL | undefined {
  return and(
    when(filter.group, inGroup),
    when(groups, (only) => or(...only.map(inGroup))),
    when(filter.repo, (repo) => eq(jobs.repo, repo)),
    when(filter.harness, (harness) => eq(jobs.harness, harness)),
    when(filter.model, (model) => (model.kind === "default" ? isNull(jobs.model) : eq(jobs.model, model.model))),
    when(filter.source, (source) => eq(jobs.source, source)),
    when(filter.activity, ({ from, to }) => and(gte(lastActivityAt, from), lt(lastActivityAt, to))),
    when(after, (cursor) => sql`(${jobs.claimedAt}, ${jobs.id}) < ${cursorKey(cursor)}`),
    when(from, (cursor) => sql`(${jobs.claimedAt}, ${jobs.id}) >= ${cursorKey(cursor)}`),
  );
}

interface JobListPageQuery {
  filter: JobListFilter;
  after: JobListCursor | null;
  /** Null for no limit. */
  limit: number | null;
  /** Only jobs in one of these groups; null for every group. */
  groups?: readonly StageGroup[] | null;
}

export const jobListQuery = (db: Queryable, { filter, after, limit, groups = null }: JobListPageQuery) => {
  const query = db
    .select({
      id: sql<JobId>`${jobs.id}`,
      title: jobs.title,
      repo: sql<RepoFullName>`${jobs.repo}`,
      harness: jobs.harness,
      model: jobs.model,
      stage: jobs.stage,
      archivedAt: jobs.archivedAt,
      interrupted: interruptedSql,
      attempt: jobs.attempt,
      claimedAt: jobs.claimedAt,
      claimedUs,
      lastActivityAt,
    })
    .from(jobs)
    .where(whereOf(filter, after, groups))
    // The list's order; `newestClaimFirst` in core is the same rule for rows added live.
    .orderBy(desc(jobs.claimedAt), desc(jobs.id));
  return limit === null ? query : query.limit(limit + 1);
};

type Found = Awaited<ReturnType<typeof jobListQuery>>[number];

async function withSpends(db: Queryable, found: readonly Found[]): Promise<JobListRow[]> {
  const spends = await jobSpends(db, found);
  return found.map((r) => ({ id: r.id, title: r.title, repo: r.repo, harness: r.harness, model: r.model, stage: r.stage, archivedAt: r.archivedAt, interrupted: r.interrupted, claimedAt: r.claimedAt, lastActivityAt: r.lastActivityAt, spend: spends.get(r.id) ?? NO_JOB_SPEND }));
}

const pageOf = (found: readonly Found[], limit: number | null) => {
  const page = limit === null ? found : found.slice(0, limit);
  const last = page.at(-1);
  return { page, next: limit !== null && found.length > limit && last ? { claimedUs: last.claimedUs, id: last.id } : null };
};

export async function listJobs(db: Queryable, query: JobListPageQuery): Promise<JobListPage> {
  const { page, next } = pageOf(await jobListQuery(db, query), query.limit);
  return { rows: await withSpends(db, page), next };
}

export type JobGroupCounts = Record<StageGroup, number>;

/** How many jobs match the filter in each stage group, over every page. */
export async function countJobGroups(db: Queryable, filter: JobListFilter): Promise<JobGroupCounts> {
  const [row] = await db.execute<Record<StageGroup, number>>(
    sql`select ${sql.join(
      StageGroup.options.map((group) => sql`count(*) filter (where ${inGroup(group)})::int as ${sql.identifier(group)}`),
      sql`, `,
    )} from ${jobs} where ${whereOf(filter, null) ?? sql`true`}`,
  ).then((result) => result.rows);
  return Object.fromEntries(StageGroup.options.map((group) => [group, Number(row?.[group] ?? 0)])) as JobGroupCounts;
}

export interface JobListView {
  /** On the first page, every matching job of the unpaged groups; empty on later pages. */
  unpaged: JobListRow[];
  /** The other groups' jobs, one page of them, newest claim first. */
  paged: JobListRow[];
  next: JobListCursor | null;
  /**
   * Where the page before this one starts: `{ after: null }` when it is the first page, null on the first page itself.
   * Pages are cut at the claims they ended on, so a job claimed since shifts the first page and not the later ones.
   */
  newer: { after: JobListCursor | null } | null;
  counts: JobGroupCounts;
  /**
   * The read's snapshot, as `pg_current_snapshot()::text`. Rows and counts come from it alone, so a job whose claim
   * transaction it did not see (`snapshotSaw`) is in neither, and a live list adds it exactly once.
   */
  snapshot: string;
}

/**
 * The `after` cursor of the page before the one `after` starts. That page ends on `after`'s own job and holds the
 * `limit` paged jobs from it upward, so it starts after the next newer job, or is the first page when there is none.
 */
async function newerPageStart(db: Queryable, filter: JobListFilter, groups: readonly StageGroup[], after: JobListCursor, limit: number): Promise<JobListCursor | null> {
  if (groups.length === 0) return null;
  const upward = await db
    .select({ claimedUs, id: sql<JobId>`${jobs.id}` })
    .from(jobs)
    .where(whereOf(filter, null, groups, after))
    .orderBy(asc(jobs.claimedAt), asc(jobs.id))
    .limit(limit + 1);
  const start = upward[limit];
  return start ? { claimedUs: start.claimedUs, id: start.id } : null;
}

/**
 * The jobs list's read. Grouping happens before paging: the groups that may need the owner (UNPAGED_GROUPS) come whole on
 * the first page, and only the rest page, so page 1 never hides a job that needs the owner and every count is a total.
 * Every query runs in one repeatable-read transaction, so rows, counts and `snapshot` agree.
 */
export async function listJobGroups(db: Db, { filter, after, limit }: { filter: JobListFilter; after: JobListCursor | null; limit: number }): Promise<JobListView> {
  const wanted = StageGroup.options.filter((group) => filter.group === null || filter.group === group);
  const unpagedGroups = after === null ? wanted.filter((group) => UNPAGED_GROUPS.includes(group)) : [];
  const pagedGroups = wanted.filter((group) => !UNPAGED_GROUPS.includes(group));
  return db.transaction(
    async (tx) => {
      const [{ snapshot } = { snapshot: "" }] = (await tx.execute<{ snapshot: string }>(sql`select pg_current_snapshot()::text as snapshot`)).rows;
      const unpagedFound = unpagedGroups.length > 0 ? await jobListQuery(tx, { filter, after: null, limit: null, groups: unpagedGroups }) : [];
      const pagedFound = pagedGroups.length > 0 ? await jobListQuery(tx, { filter, after, limit, groups: pagedGroups }) : [];
      const counts = await countJobGroups(tx, filter);
      const { page, next } = pageOf(pagedFound, limit);
      const rows = await withSpends(tx, [...unpagedFound, ...page]);
      const newer = after === null ? null : { after: await newerPageStart(tx, filter, pagedGroups, after, limit) };
      return { unpaged: rows.slice(0, unpagedFound.length), paged: rows.slice(unpagedFound.length), next, newer, counts, snapshot };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
