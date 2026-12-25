import { type BoardCard, boardCard, localWorkflowsRequested, type TaskStarter } from "@factory/core";
import { createDatabase, type Database, directAddress, listBoard, REQUEST_STATEMENT_TIMEOUT_MS, type SealingKeys, sealingKeysFrom } from "@factory/db";
import { createLens, LENS_LIMITS, type Lens, type LensOptions, loadLensScript } from "@factory/driver/lens";
import { connectDashboardPlatform, type DashboardPlatform, localSandboxRoot } from "@factory/sandbox";
import { attachDatabasePool } from "@vercel/functions";
import type pg from "pg";
import { driverDist } from "./driver-dist";
import { localLens } from "./lens/local-lens";
import { lensReads, type LensReads } from "./lens/reads";
import { BOARD_TIMING } from "./live/board-stream";
import { createHub, type JobHub } from "./live/hub";
import { sharedRead, type SharedRead } from "./live/shared-read";

/** Below checkHealth's outer deadline, so the driver retires a stalled connection before the probe gives up on it. */
export const DRIVER_TIMEOUT_MS = 1_500;

function env(name: "DATABASE_URL"): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

// Next loads this module once per bundle layer (pages, route handlers, server actions) in one process. Each copy
// would open its own pool and LISTEN connection, so both live on globalThis and stay one per process.
const shared = globalThis as typeof globalThis & { factoryDatabase?: Database; factoryHub?: JobHub; factoryBoard?: SharedRead<BoardCard[]> };

function openDatabase(): Database {
  const database = createDatabase(env("DATABASE_URL"), 5, { statementTimeoutMs: REQUEST_STATEMENT_TIMEOUT_MS });
  // Vercel suspends an idle instance; this keeps it awake until the pool has closed its idle connections.
  if (process.env.VERCEL) attachDatabasePool(database.pool);
  return database;
}

export function db(): Database {
  shared.factoryDatabase ??= openDatabase();
  return shared.factoryDatabase;
}

export function hub(): JobHub {
  shared.factoryHub ??= createHub(directAddress(process.env));
  return shared.factoryHub;
}

/** The board every live board stream of this process follows: one read per change, fanned out to each admitted tab. */
export function liveBoard(): SharedRead<BoardCard[]> {
  shared.factoryBoard ??= sharedRead(async () => (await listBoard(db().db)).map((row) => boardCard(row)), (wake) => hub().onAny(wake), { coalesceMs: BOARD_TIMING.coalesceMs, maxAgeMs: BOARD_TIMING.pollMs });
  return shared.factoryBoard;
}

let connected: DashboardPlatform | undefined;

const platform = (): DashboardPlatform => (connected ??= connectDashboardPlatform(process.env, "the dashboard"));

/** Loaded at the first start: a page that only reads never needs the Workflow SDK. */
export const tasks = async (): Promise<TaskStarter> => (await import("./pipeline/starter")).workflowTasks;

let sandboxLens: Promise<Lens> | undefined;

const platformLens = async (opts: LensOptions): Promise<Lens> => createLens(await platform().sandboxApi(), opts);

/** Locally the sandboxes are directories the local pipeline makes, so the Lens reads them there. */
export function lens(): Promise<Lens> {
  const opts: LensOptions = { clock: () => new Date(), script: () => loadLensScript(driverDist()) };
  sandboxLens ??= localWorkflowsRequested(process.env) ? Promise.resolve(localLens(localSandboxRoot(process.env), opts)) : platformLens(opts);
  sandboxLens.catch(() => {
    sandboxLens = undefined;
  });
  return sandboxLens;
}

const sharedReads = globalThis as typeof globalThis & { factoryLensReads?: LensReads };

export function reads(): LensReads {
  sharedReads.factoryLensReads ??= lensReads({ now: Date.now, cacheMs: LENS_LIMITS.cacheMs, concurrent: LENS_LIMITS.concurrent });
  return sharedReads.factoryLensReads;
}

export const sealingKey = (): SealingKeys => sealingKeysFrom(process.env);

// pg reads query_timeout per query (lib/client.js) and destroys the client on release, but @types/pg leaves it off QueryConfig.
const PING: pg.QueryConfig & { query_timeout: number } = { text: "select 1", query_timeout: DRIVER_TIMEOUT_MS };

export const pingDatabase = (pool: pg.Pool) => pool.query(PING);
