import type { JobId, RepoFullName } from "@factory/core";
import { prOpened } from "@factory/events";
import { and, eq, sql } from "drizzle-orm";
import type { Queryable } from "./pool";
import { events, jobs } from "./schema";

export interface RecordedScreenshot {
  repo: RepoFullName;
  sha256: string;
}

export async function recordedScreenshot(db: Queryable, job: JobId, blob: string): Promise<RecordedScreenshot | null> {
  const [row] = await db
    .select({ payload: events.payload, repo: jobs.repo })
    .from(events)
    .innerJoin(jobs, eq(jobs.id, events.job))
    .where(
      and(
        eq(events.job, job),
        eq(events.type, prOpened.type),
        sql`${events.payload} -> 'evidence' -> 'shots' @> jsonb_build_array(jsonb_build_object('blob_sha', ${blob}::text))`,
      ),
    )
    .limit(1);
  if (!row) return null;
  const shot = prOpened.payload.parse(row.payload).evidence?.shots.find((s) => s.blob_sha === blob);
  return shot ? { repo: row.repo as RepoFullName, sha256: shot.sha256 } : null;
}
