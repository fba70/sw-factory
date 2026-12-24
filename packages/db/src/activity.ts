import type { ConnectedSource, JobId, RepoFullName } from "@factory/core";
import { type Activity, activityOf, FACTORY_CONTROL_REASONS, type LoggedFact } from "@factory/events";
import { type SQL, sql } from "drizzle-orm";
import { feedEventOf } from "./feed";
import type { Queryable } from "./pool";
import type { LogEvent } from "./read";
import { HUMAN_TYPE_LIST } from "./schema";
import { parseStream, SETTINGS_STREAM, type StreamKey } from "./streams";

export type ActivitySubject = { kind: "job"; job: JobId; title: string | null } | { kind: "member"; login: string } | { kind: "settings" } | { kind: "repo"; repo: RepoFullName } | { kind: "account" } | { kind: "source"; source: ConnectedSource };

export type ActivityEntry = Activity & { subject: ActivitySubject };

export interface ActivityPage {
  entries: ActivityEntry[];
  actors: string[];
  next: number | null;
  /** Where the page before this one starts: `{ before: null }` for the first page, null on the first page itself. */
  newer: { before: number | null } | null;
}

const FACTORY_CONTROL_LIST = sql.raw(FACTORY_CONTROL_REASONS.map((reason) => `'${reason}'`).join(", "));

/** ACTIVITY's row for control.requested returns null for the factory's own stops, so the page never counts one. */
const HUMAN = sql`e.type in (${HUMAN_TYPE_LIST}) and (e.job is not null or e.stream like 'member:%' or e.stream = ${SETTINGS_STREAM} or e.stream like 'repo:%' or e.stream like 'account:%' or e.stream like 'source:%') and not (e.type = 'control.requested' and e.payload->>'reason' in (${FACTORY_CONTROL_LIST}))`;

export const activityQuery = ({ before, limit }: { before?: number | undefined; limit: number }): SQL => sql`
  select e.seq, e.tx::text as tx, e.stream, e.stream_version as "streamVersion", e.job, e.type, e.version, e.source,
         e.idempotency_key as "idempotencyKey", e.payload, e.created_at as "createdAt", j.title
  from events e left join jobs j on j.id = e.job
  where ${HUMAN} ${before === undefined ? sql`` : sql`and e.seq < ${before}`}
  order by e.seq desc
  limit ${limit + 1}`;

export async function newestActivity(db: Queryable): Promise<number> {
  const { rows } = await db.execute<{ seq: string | null }>(sql`select max(e.seq) as seq from events e where ${HUMAN}`);
  return Number(rows[0]?.seq ?? 0);
}

/**
 * The `before` of the page ahead of the one `before` opens. That page ends on the entry at `before` and holds the
 * `limit` entries from it upward, so it opens below the next newer entry, or is the first page when there is none.
 */
async function newerPageStart(db: Queryable, before: number, limit: number): Promise<number | null> {
  const { rows } = await db.execute<{ seq: string }>(sql`select e.seq from events e where ${HUMAN} and e.seq >= ${before} order by e.seq asc limit ${limit + 1}`);
  const start = rows[limit];
  return start ? Number(start.seq) : null;
}

function subjectOf(key: StreamKey, job: JobId, title: string | null): ActivitySubject {
  if (key.kind === "member") return { kind: "member", login: key.login };
  if (key.kind === "settings") return { kind: "settings" };
  if (key.kind === "repo") return { kind: "repo", repo: key.repo };
  if (key.kind === "account") return { kind: "account" };
  if (key.kind === "source") return { kind: "source", source: key.source };
  return { kind: "job", job, title };
}

type Row =Omit<LogEvent, "seq" | "createdAt"> & { seq: string; createdAt: string; title: string | null };

export async function listActivity(db: Queryable, page: { before?: number | undefined; limit: number }): Promise<ActivityPage> {
  const { rows } = await db.execute<Row>(activityQuery(page));
  const shown = rows.slice(0, page.limit);
  const facts = shown.flatMap((raw): LoggedFact[] => {
    const { event } = feedEventOf({ ...raw, seq: Number(raw.seq), createdAt: new Date(raw.createdAt) });
    return event.type === "feed.unreadable" ? [] : [{ key: raw.seq, at: new Date(raw.createdAt).toISOString(), source: raw.source, event }];
  });
  const rowOf = new Map(shown.map((raw) => [raw.seq, raw]));
  const entries = activityOf(facts).map((a): ActivityEntry => {
    const { job, title, stream } = rowOf.get(a.key)!;
    return { ...a, subject: subjectOf(parseStream(stream), job as JobId, title) };
  });
  const last = rows.length > page.limit ? shown.at(-1) : undefined;
  const newer = page.before === undefined ? null : { before: await newerPageStart(db, page.before, page.limit) };
  return { entries, actors: [...new Set(entries.map((e) => e.actor))], next: last ? Number(last.seq) : null, newer };
}
