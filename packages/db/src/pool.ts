// Adapted from render-examples/software-factory (MIT, © 2026 Render Services, Inc.), app/db/pool.ts@21ce196
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { isPooled } from "./address";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Anything reads run on: the pool or an open transaction. */
export type Queryable = Db | Tx;

export interface Database {
  db: Db;
  pool: pg.Pool;
  end(): Promise<void>;
}

const XMIN_GATE_HOLD_MAX_MS = 30_000;

/** No dashboard read or write should take this long; the timeout frees the pool slot of one that does. */
export const REQUEST_STATEMENT_TIMEOUT_MS = 15_000;

/**
 * What a connection gets when it asks for nothing. `migrate` stores these on the database, because Neon's pooler refuses
 * connection options and shares one server connection between clients, so nothing a client sets there stays its own.
 * JIT is off because the planner's cost estimates for the board's lateral joins pass `jit_above_cost`, and compiling them
 * took longer than running them.
 */
export const DATABASE_DEFAULTS = {
  jit: "off",
  idle_in_transaction_session_timeout: XMIN_GATE_HOLD_MAX_MS,
  statement_timeout: REQUEST_STATEMENT_TIMEOUT_MS,
} as const;

export interface PoolOptions {
  /** Cancels a statement that runs longer. Leave it unset where a statement may legitimately run long: rebuild, workflow tasks. */
  statementTimeoutMs?: number;
}

/**
 * The settings travel in `options`, because Neon's proxy accepts pg's own `statement_timeout` and
 * `idle_in_transaction_session_timeout` parameters and then drops them without an error.
 */
export const startupOptions = (settings: Record<string, string | number>) =>
  Object.entries(settings)
    .map(([name, value]) => `-c ${name}=${value}`)
    .join(" ");

function connectionOptions(connectionString: string, statementTimeoutMs: number): { options?: string } {
  if (!isPooled(connectionString)) return { options: startupOptions({ ...DATABASE_DEFAULTS, statement_timeout: statementTimeoutMs }) };
  if (statementTimeoutMs !== REQUEST_STATEMENT_TIMEOUT_MS) throw new Error(`the pooled database address always cancels a statement after ${REQUEST_STATEMENT_TIMEOUT_MS} ms: use the direct address (DATABASE_URL_UNPOOLED) for any other limit`);
  return {};
}

export function createDatabase(connectionString: string, max = 5, { statementTimeoutMs = 0 }: PoolOptions = {}): Database {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 10_000, ...connectionOptions(connectionString, statementTimeoutMs) });
  pool.on("error", (error) => console.error(JSON.stringify({ level: "warn", msg: "idle database connection failed", error: error.message })));
  return { db: drizzle({ client: pool, schema }), pool, end: () => pool.end() };
}
