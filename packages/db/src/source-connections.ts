import { type ActorId, type ConnectedSource, RepoFullName } from "@factory/core";
import { sourceSaved } from "@factory/events";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Queryable, Tx } from "./pool";
import { streamHead } from "./read";
import { type SourceConnectionState, sourceConnections } from "./schema";
import { needsReseal, type SealingKeys, seal, unseal } from "./sealed";
import { insertEvents } from "./store";
import { sourceStream } from "./streams";

const id = z.string().min(1).max(200);
const NotifyTarget = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("owner_dm") }), z.strictObject({ kind: z.literal("channel"), id })]);

const CONFIG = {
  linear: z.strictObject({
    organizationId: id.nullable(),
    organizationName: z.string().nullable(),
    urlKey: z.string().nullable(),
    webhookId: id.nullable(),
    webhookUrl: z.url().nullable().default(null),
    defaultRepo: RepoFullName.nullable(),
    oauthClientId: id.nullable(),
  }),
  slack: z.strictObject({
    teamId: id.nullable(),
    teamName: z.string().nullable(),
    botUserId: id.nullable(),
    oauthClientId: id.nullable(),
    notify: NotifyTarget,
    notifyFrom: z.iso.datetime({ offset: true }).nullable().default(null),
    notifyProblem: z.string().nullable().default(null),
    notifyFailures: z.number().int().nonnegative().default(0),
  }),
} as const;

const INBOUND = {
  linear: z.strictObject({ webhookSecret: z.string().nullable(), oauthClientSecret: z.string().nullable() }),
  slack: z.strictObject({ signingSecret: z.string(), oauthClientSecret: z.string().nullable() }),
} as const;

const OUTBOUND = {
  linear: z.strictObject({ apiKey: z.string() }),
  slack: z.strictObject({ botToken: z.string() }),
} as const;

export type SourceConfig = { [S in ConnectedSource]: z.infer<(typeof CONFIG)[S]> };
type SourceConfigInput = { [S in ConnectedSource]: z.input<(typeof CONFIG)[S]> };
/** What verifies a delivery and exchanges a link code. The web app may read it. */
export type SourceInbound = { [S in ConnectedSource]: z.infer<(typeof INBOUND)[S]> };
/** What writes to the team's tools. Only Workflow tasks read it; lint bans `sourceOutbound` from apps/web. */
export type SourceOutbound = { [S in ConnectedSource]: z.infer<(typeof OUTBOUND)[S]> };

const purpose = (source: ConnectedSource, column: "inbound" | "outbound") => `source_connections.${source}.${column}`;

export interface SourceConnectionInput<S extends ConnectedSource> {
  config: SourceConfigInput[S];
  inbound: SourceInbound[S];
  outbound: SourceOutbound[S];
  state: SourceConnectionState;
}

const WORKSPACE: { [S in ConnectedSource]: (config: SourceConfigInput[S]) => string | null } = {
  linear: (config) => config.organizationId,
  slack: (config) => config.teamId,
};

/** The Linear organization or Slack team the factory is connected to, or null until the connect task has read it. */
export const workspaceOf = <S extends ConnectedSource>(source: S, config: SourceConfigInput[S]): string | null => (WORKSPACE[source] as (config: SourceConfigInput[S]) => string | null)(config);

function sealedRow<S extends ConnectedSource>(keys: SealingKeys, source: S, input: SourceConnectionInput<S>, by: ActorId) {
  const config = CONFIG[source].parse(input.config);
  const inbound = INBOUND[source].parse(input.inbound);
  if ((config.oauthClientId === null) !== (inbound.oauthClientSecret === null)) throw new Error(`the ${source} OAuth client needs both its id and its secret, or neither`);
  return {
    config,
    inbound: seal(keys, purpose(source, "inbound"), JSON.stringify(inbound)),
    outbound: seal(keys, purpose(source, "outbound"), JSON.stringify(OUTBOUND[source].parse(input.outbound))),
    state: input.state,
    detail: null,
    updatedAt: new Date(),
    updatedBy: by,
  };
}

export async function saveSourceConnection<S extends ConnectedSource>(db: Queryable, keys: SealingKeys, source: S, input: SourceConnectionInput<S>, by: ActorId): Promise<{ updatedAt: Date }> {
  const row = { ...sealedRow(keys, source, input, by), candidate: null };
  const [saved] = await db
    .insert(sourceConnections)
    .values({ source, ...row })
    .onConflictDoUpdate({ target: sourceConnections.source, set: row })
    .returning({ updatedAt: sourceConnections.updatedAt });
  if (!saved) throw new Error(`the ${source} connection was not written`);
  return saved;
}

export async function saveSourceCandidate<S extends ConnectedSource>(db: Queryable, keys: SealingKeys, source: S, input: SourceConnectionInput<S>, by: ActorId): Promise<{ updatedAt: Date }> {
  const { outbound, ...row } = sealedRow(keys, source, input, by);
  const [saved] = await db
    .insert(sourceConnections)
    .values({ source, ...row, outbound, candidate: null })
    .onConflictDoUpdate({ target: sourceConnections.source, set: { ...row, candidate: outbound } })
    .returning({ updatedAt: sourceConnections.updatedAt });
  if (!saved) throw new Error(`the ${source} connection was not written`);
  return saved;
}

/**
 * Records the owner's save of a source's credentials, before the transaction writes them. False for a request id already
 * recorded: the caller then writes nothing, so a resubmitted older form cannot bring back the credentials it carried.
 */
export async function recordSourceSaved(tx: Tx, source: ConnectedSource, by: ActorId, requestId: string): Promise<boolean> {
  const stream = sourceStream(source);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${stream}, 0))`);
  const [appended] = await insertEvents(tx, stream, [{ type: sourceSaved, source: "web", payload: { by, request_id: requestId }, idempotencyKey: `source.saved:${source}:${requestId}` }], { expectedVersion: await streamHead(tx, stream) });
  return appended?.inserted === true;
}

export interface SourceConnectionInfo<S extends ConnectedSource> {
  config: SourceConfig[S];
  state: SourceConnectionState;
  detail: string | null;
  updatedAt: Date;
}

export async function sourceConfig<S extends ConnectedSource>(db: Queryable, source: S): Promise<SourceConnectionInfo<S> | null> {
  const [row] = await db
    .select({ config: sourceConnections.config, state: sourceConnections.state, detail: sourceConnections.detail, updatedAt: sourceConnections.updatedAt })
    .from(sourceConnections)
    .where(eq(sourceConnections.source, source));
  return row ? { config: CONFIG[source].parse(row.config) as SourceConfig[S], state: row.state, detail: row.detail, updatedAt: row.updatedAt } : null;
}

/** The sources with a stored connection, read without parsing their config, so one unreadable row hides no other reading. */
export async function connectedSources(db: Queryable): Promise<ConnectedSource[]> {
  const rows = await db.select({ source: sourceConnections.source }).from(sourceConnections);
  return rows.map((row) => row.source).sort();
}

export async function setSourceState(db: Queryable, source: ConnectedSource, state: SourceConnectionState, detail: string | null = null): Promise<boolean> {
  const updated = await db.update(sourceConnections).set({ state, detail, updatedAt: new Date() }).where(eq(sourceConnections.source, source)).returning({ source: sourceConnections.source });
  return updated.length > 0;
}

export type SourceConfigPatch<S extends ConnectedSource> = Partial<Omit<SourceConfig[S], "oauthClientId">>;

export async function updateSourceConfig<S extends ConnectedSource>(db: Queryable, source: S, patch: SourceConfigPatch<S>, onlyIf: (config: SourceConfig[S]) => boolean = () => true): Promise<SourceConfig[S]> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ config: sourceConnections.config }).from(sourceConnections).where(eq(sourceConnections.source, source)).for("update");
    if (!row) throw new Error(`no ${source} connection to update`);
    const current = CONFIG[source].parse(row.config) as SourceConfig[S];
    if (!onlyIf(current)) return current;
    const { oauthClientId } = current;
    const config = CONFIG[source].parse({ ...(row.config as object), ...patch, oauthClientId }) as SourceConfig[S];
    await tx.update(sourceConnections).set({ config, updatedAt: new Date() }).where(eq(sourceConnections.source, source));
    return config;
  });
}

export interface SourcePatch<S extends ConnectedSource> {
  state?: SourceConnectionState;
  detail?: string | null;
  config?: SourceConfigPatch<S>;
  promoteCandidate?: true;
}

const savedAtMatches = (row: { updatedAt: Date }, savedAt: Date | null) => savedAt === null || row.updatedAt.getTime() === savedAt.getTime();

export async function patchSourceConnection<S extends ConnectedSource>(db: Queryable, source: S, savedAt: Date | null, patch: SourcePatch<S>): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ config: sourceConnections.config, updatedAt: sourceConnections.updatedAt }).from(sourceConnections).where(eq(sourceConnections.source, source)).for("update");
    if (!row || !savedAtMatches(row, savedAt)) return false;
    const current = CONFIG[source].parse(row.config);
    const config = patch.config ? CONFIG[source].parse({ ...current, ...patch.config, oauthClientId: current.oauthClientId }) : current;
    await tx
      .update(sourceConnections)
      .set({
        config,
        ...(patch.state && { state: patch.state }),
        ...(patch.detail !== undefined && { detail: patch.detail }),
        ...(patch.promoteCandidate && { outbound: sql`coalesce(${sourceConnections.candidate}, ${sourceConnections.outbound})`, candidate: null }),
      })
      .where(eq(sourceConnections.source, source));
    return true;
  });
}

export async function ensureLinearWebhookSecret(db: Queryable, keys: SealingKeys, savedAt: Date, fresh: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ inbound: sourceConnections.inbound, updatedAt: sourceConnections.updatedAt }).from(sourceConnections).where(eq(sourceConnections.source, "linear")).for("update");
    if (!row || !savedAtMatches(row, savedAt)) return null;
    const inbound = INBOUND.linear.parse(JSON.parse(unseal(keys, purpose("linear", "inbound"), row.inbound)));
    if (inbound.webhookSecret) return inbound.webhookSecret;
    await tx
      .update(sourceConnections)
      .set({ inbound: seal(keys, purpose("linear", "inbound"), JSON.stringify({ ...inbound, webhookSecret: fresh })) })
      .where(eq(sourceConnections.source, "linear"));
    return fresh;
  });
}

export async function linearWebhookSecret(db: Queryable, keys: SealingKeys): Promise<{ secret: string | null; organizationId: string | null } | null> {
  const [row] = await db.select({ config: sourceConnections.config, inbound: sourceConnections.inbound }).from(sourceConnections).where(eq(sourceConnections.source, "linear"));
  if (!row) return null;
  const { webhookSecret } = INBOUND.linear.parse(JSON.parse(unseal(keys, purpose("linear", "inbound"), row.inbound)));
  return { secret: webhookSecret, organizationId: CONFIG.linear.parse(row.config).organizationId };
}

export async function lockSourceConnection<S extends ConnectedSource>(tx: Queryable, keys: SealingKeys, source: S): Promise<{ config: SourceConfig[S]; inbound: SourceInbound[S] } | null> {
  const [row] = await tx.select({ config: sourceConnections.config, inbound: sourceConnections.inbound }).from(sourceConnections).where(eq(sourceConnections.source, source)).for("update");
  if (!row) return null;
  return { config: CONFIG[source].parse(row.config) as SourceConfig[S], inbound: INBOUND[source].parse(JSON.parse(unseal(keys, purpose(source, "inbound"), row.inbound))) as SourceInbound[S] };
}

export async function countOwnerDmFailure(db: Queryable, problem: string, limit: number): Promise<SourceConfig["slack"]> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ config: sourceConnections.config }).from(sourceConnections).where(eq(sourceConnections.source, "slack")).for("update");
    if (!row) throw new Error("no slack connection to count a failure on");
    const current = CONFIG.slack.parse(row.config);
    if (current.notify.kind !== "owner_dm" || current.notifyProblem !== null) return current;
    const failures = current.notifyFailures + 1;
    const config = CONFIG.slack.parse({ ...current, ...(failures >= limit ? { notifyProblem: problem, notifyFailures: 0 } : { notifyFailures: failures }) });
    await tx.update(sourceConnections).set({ config, updatedAt: new Date() }).where(eq(sourceConnections.source, "slack"));
    return config;
  });
}

export async function sourceInbound<S extends ConnectedSource>(db: Queryable, keys: SealingKeys, source: S): Promise<SourceInbound[S] | null> {
  const [row] = await db.select({ inbound: sourceConnections.inbound }).from(sourceConnections).where(eq(sourceConnections.source, source));
  return row ? (INBOUND[source].parse(JSON.parse(unseal(keys, purpose(source, "inbound"), row.inbound))) as SourceInbound[S]) : null;
}

export async function sourceOutbound<S extends ConnectedSource>(db: Queryable, keys: SealingKeys, source: S, which: "working" | "candidate" = "working"): Promise<SourceOutbound[S] | null> {
  const [row] = await db.select({ outbound: sourceConnections.outbound, candidate: sourceConnections.candidate }).from(sourceConnections).where(eq(sourceConnections.source, source));
  if (!row) return null;
  const sealed = which === "candidate" ? (row.candidate ?? row.outbound) : row.outbound;
  return OUTBOUND[source].parse(JSON.parse(unseal(keys, purpose(source, "outbound"), sealed))) as SourceOutbound[S];
}

export interface SourceSave<S extends ConnectedSource> {
  outbound: SourceOutbound[S];
  version: string;
}

export async function sourceSave<S extends ConnectedSource>(db: Queryable, keys: SealingKeys, source: S): Promise<SourceSave<S> | null> {
  const [row] = await db.select({ outbound: sourceConnections.outbound }).from(sourceConnections).where(eq(sourceConnections.source, source));
  return row ? { outbound: OUTBOUND[source].parse(JSON.parse(unseal(keys, purpose(source, "outbound"), row.outbound))) as SourceOutbound[S], version: row.outbound } : null;
}

export interface SourceSaveOutcome<S extends ConnectedSource> {
  state: SourceConnectionState;
  detail: string | null;
  config?: (current: SourceConfig[S]) => SourceConfigPatch<S>;
}

export async function settleSourceSave<S extends ConnectedSource>(db: Queryable, source: S, version: string, outcome: SourceSaveOutcome<S>): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ config: sourceConnections.config }).from(sourceConnections).where(and(eq(sourceConnections.source, source), eq(sourceConnections.outbound, version))).for("update");
    if (!row) return false;
    const current = CONFIG[source].parse(row.config) as SourceConfig[S];
    const config = CONFIG[source].parse({ ...current, ...outcome.config?.(current), oauthClientId: current.oauthClientId });
    await tx.update(sourceConnections).set({ config, state: outcome.state, detail: outcome.detail, updatedAt: new Date() }).where(eq(sourceConnections.source, source));
    return true;
  });
}

export async function resealSourceConnections(db: Queryable, keys: SealingKeys): Promise<Partial<Record<ConnectedSource, "resealed" | "current">>> {
  const rows = await db.select({ source: sourceConnections.source, inbound: sourceConnections.inbound, outbound: sourceConnections.outbound, candidate: sourceConnections.candidate }).from(sourceConnections);
  const result: Partial<Record<ConnectedSource, "resealed" | "current">> = {};
  for (const row of rows) {
    if (!needsReseal(keys, row.inbound) && !needsReseal(keys, row.outbound) && !(row.candidate && needsReseal(keys, row.candidate))) {
      result[row.source] = "current";
      continue;
    }
    const reseal = (column: "inbound" | "outbound", sealed: string) => seal(keys, purpose(row.source, column), unseal(keys, purpose(row.source, column), sealed));
    const updated = await db
      .update(sourceConnections)
      .set({ inbound: reseal("inbound", row.inbound), outbound: reseal("outbound", row.outbound), candidate: row.candidate && reseal("outbound", row.candidate) })
      .where(eq(sourceConnections.inbound, row.inbound))
      .returning({ source: sourceConnections.source });
    if (updated.length !== 1) throw new Error(`the ${row.source} connection changed while it was being re-sealed; run reseal again`);
    result[row.source] = "resealed";
  }
  return result;
}
