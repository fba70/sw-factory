// Adapted from render-examples/software-factory (MIT, © 2026 Render Services, Inc.), app/db/migrate.ts@21ce196
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { requireDirect } from "./address";
import { DATABASE_DEFAULTS, startupOptions } from "./pool";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const LOCK_NOT_AVAILABLE = "55P03";

export interface MigrateOptions {
  migrationsFolder?: string;
  /** How long one statement may wait for a table lock before the run gives up and retries. */
  lockTimeoutMs?: number;
  attempts?: number;
  /** The wait after the first lock timeout; it doubles after each further one. */
  backoffMs?: number;
}

/**
 * Applies pending drizzle-kit migrations and records them in drizzle's bookkeeping table. A session lock, polled for, keeps
 * two processes starting at once from both applying them. Every statement waits at most `lockTimeoutMs` for a lock, so a
 * migration queued behind a long reader never queues every write behind itself; the run then retries with backoff.
 * Consecutive migrations share one transaction, as drizzle's own migrator does. A migration that uses CONCURRENTLY runs
 * statement by statement outside a transaction, as Postgres requires, and ends the transaction before it.
 * Every run also stores the connection defaults on the database, which a restored or copied database does not carry.
 */
export async function migrate(connectionString: string, { migrationsFolder = MIGRATIONS, lockTimeoutMs = 5_000, attempts = 5, backoffMs = 1_000 }: MigrateOptions = {}): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });
  requireDirect(connectionString, "migrate");
  const client = new pg.Client({ connectionString, options: startupOptions({ jit: "off", statement_timeout: 0 }) });
  await client.connect();
  try {
    await takeMigrateLock(client);
    await client.query("select set_config('lock_timeout', $1, false)", [`${lockTimeoutMs}ms`]);
    for (let attempt = 1; ; attempt++) {
      try {
        await applyPending(client, migrations);
        return await storeDefaults(client);
      } catch (error) {
        if ((error as { code?: string }).code !== LOCK_NOT_AVAILABLE || attempt >= attempts) throw error;
        const waitMs = backoffMs * 2 ** (attempt - 1);
        console.error(JSON.stringify({ level: "warn", msg: "a migration timed out waiting for a lock; retrying", attempt, waitMs }));
        await sleep(waitMs);
      }
    }
  } finally {
    await client.end();
  }
}

async function storeDefaults(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ name: string }>("select current_database() as name");
  const database = client.escapeIdentifier(rows[0]!.name);
  for (const [setting, value] of Object.entries(DATABASE_DEFAULTS)) await client.query(`alter database ${database} set ${setting} = ${client.escapeLiteral(String(value))}`);
}

const LOCK_POLL_MS = 100;

/**
 * Polls for the session lock instead of blocking on it: CREATE INDEX CONCURRENTLY waits for every open transaction, and a
 * process blocked in `pg_advisory_lock` holds one, so the holder's concurrent build and the waiter would deadlock.
 */
async function takeMigrateLock(client: pg.Client): Promise<void> {
  for (;;) {
    const { rows } = await client.query<{ taken: boolean }>("select pg_try_advisory_lock(hashtext('software-factory:migrate')) as taken");
    if (rows[0]?.taken) return;
    await sleep(LOCK_POLL_MS);
  }
}

const usesConcurrently = (migration: MigrationMeta) => migration.sql.some((statement) => /\bconcurrently\b/i.test(statement));

async function record(client: pg.Client, migration: MigrationMeta): Promise<void> {
  for (const statement of migration.sql) await client.query(statement);
  await client.query("insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)", [migration.hash, migration.folderMillis]);
}

async function applyPending(client: pg.Client, migrations: MigrationMeta[]): Promise<void> {
  await client.query("create schema if not exists drizzle");
  await client.query("create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)");
  const { rows } = await client.query<{ created_at: string }>("select created_at from drizzle.__drizzle_migrations order by created_at desc limit 1");
  const newest = rows[0] ? Number(rows[0].created_at) : -Infinity;
  const pending = migrations.filter((m) => m.folderMillis > newest);
  while (pending.length > 0) {
    const concurrent = pending.findIndex(usesConcurrently);
    if (concurrent === 0) {
      await record(client, pending.shift()!);
      continue;
    }
    const run = pending.splice(0, concurrent === -1 ? pending.length : concurrent);
    await client.query("begin");
    try {
      for (const migration of run) await record(client, migration);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }
}
