import type { RepoFullName, SnapshotBuildStatus } from "@factory/core";
import { sql } from "drizzle-orm";
import type { Queryable } from "./pool";

export interface BuildMark {
  id: string;
  status: SnapshotBuildStatus;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
}

/** Each image's newest builds, oldest first. Warm images are listed for enabled repos only, by name. */
export interface SnapshotHistory {
  base: BuildMark[];
  warm: { repo: RepoFullName; builds: BuildMark[] }[];
}

type Row = { id: string; status: SnapshotBuildStatus; started_at: string | Date; finished_at: string | Date | null; error: string | null };

const markOf = (row: Row): BuildMark => ({ id: row.id, status: row.status, startedAt: new Date(row.started_at), finishedAt: row.finished_at === null ? null : new Date(row.finished_at), error: row.error });

export async function snapshotHistory(db: Queryable, perImage: number): Promise<SnapshotHistory> {
  const [base, warm] = await Promise.all([
    db.execute<Row>(sql`select id, status, started_at, finished_at, error from base_snapshots order by started_at desc, id desc limit ${perImage}`),
    db.execute<Row & { repo: RepoFullName }>(sql`
      select repo, id, status, started_at, finished_at, error from (
        select w.*, row_number() over (partition by w.repo order by w.started_at desc, w.id desc) as n
        from warm_snapshots w join repos r on r.full_name = w.repo where r.enabled) ranked
      where n <= ${perImage} order by repo, started_at, id`),
  ]);
  const byRepo = new Map<RepoFullName, BuildMark[]>();
  for (const row of warm.rows) byRepo.set(row.repo, [...(byRepo.get(row.repo) ?? []), markOf(row)]);
  return { base: base.rows.map(markOf).reverse(), warm: [...byRepo].map(([repo, builds]) => ({ repo, builds })) };
}
