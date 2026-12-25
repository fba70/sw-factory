import { lt, sql } from "drizzle-orm";
import type { Db } from "./pool";
import { rateLimits } from "./schema";

export interface RateLimit {
  key: string;
  max: number;
  windowMs: number;
}

/**
 * Counts one use against every limit and says whether all of them still allow it. A refused use counts too, but never
 * extends its window. The database clock and an atomic upsert make the count exact across the instances of the app.
 */
export async function withinLimits(db: Db, limits: readonly RateLimit[]): Promise<boolean> {
  const t = rateLimits;
  await db.delete(t).where(lt(t.endsAt, sql`now()`));
  const counted = await Promise.all(
    limits.map(async ({ key, max, windowMs }) => {
      const endsAt = sql`now() + ${windowMs} * interval '1 millisecond'`;
      const [row] = await db
        .insert(t)
        .values({ key, hits: 1, endsAt })
        .onConflictDoUpdate({
          target: t.key,
          set: { hits: sql`case when ${t.endsAt} < now() then 1 else ${t.hits} + 1 end`, endsAt: sql`case when ${t.endsAt} < now() then excluded.ends_at else ${t.endsAt} end` },
        })
        .returning({ hits: t.hits });
      return row !== undefined && row.hits <= max;
    }),
  );
  return counted.every(Boolean);
}
