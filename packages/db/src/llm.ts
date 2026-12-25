import { modelCostUsd, type TurnId } from "@factory/core";
import { driverFinished } from "@factory/events";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "./pool";
import { events } from "./schema";
import { turnStream } from "./streams";

/** The turn's tokens at list prices, or null when its driver reported none by model or a model has no price. */
export async function pricedTurnUsd(db: Db, turn: TurnId): Promise<number | null> {
  const [last] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.stream, turnStream(turn)), eq(events.type, driverFinished.type)))
    .orderBy(desc(events.streamVersion))
    .limit(1);
  const models = driverFinished.payload.safeParse(last?.payload).data?.models ?? [];
  return modelCostUsd(models.map(({ model, tokens: t }) => ({ model, tokens: { input: t.input, output: t.output, cacheRead: t.cache_read, cacheWrite: t.cache_write } })));
}
