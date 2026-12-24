import { describe } from "./test";
import { randomUUID } from "node:crypto";
import pg from "pg";

/** Only an explicit SKIP_DB_TESTS=1 skips Postgres tests; a missing database otherwise fails them. */
export const SKIP_DB_TESTS = process.env.SKIP_DB_TESTS === "1";

export function describeDb(label: string, suite: () => void): void {
  if (SKIP_DB_TESTS) return describe.skip(label, suite);
  describe(label, suite);
}

/** The direct address of the server that tests create their own databases on. */
function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("Postgres tests need TEST_DATABASE_URL, or DATABASE_URL_UNPOOLED in .env.local. Set SKIP_DB_TESTS=1 to skip them.");
  return url;
}

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

/** Every test database's name starts with this and the second it was made, so the runner can find one a killed run left. */
export const TEST_DATABASE_PREFIX = "sf_test_";
export const testDatabaseName = (): string => `${TEST_DATABASE_PREFIX}${Math.floor(Date.now() / 1000)}_${randomUUID().replaceAll("-", "")}`;

/**
 * A new, empty database on the test server, prepared by `setup`. When `setup` is the factory's own `migrate`, the database
 * is a copy of the one the test runner migrated for this run, because migrating over the network takes many seconds.
 */
export async function freshDatabase({ setup }: { setup?: (url: string) => Promise<void> } = {}): Promise<TestDatabase> {
  const server = adminUrl();
  const name = testDatabaseName();
  const template = setup?.name === "migrate" ? process.env.TEST_TEMPLATE_DATABASE : undefined;
  const admin = async (statement: string) => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  await admin(`create database ${name}${template ? ` template ${template}` : ""}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  const database = { url: url.toString(), drop: () => admin(`drop database ${name} with (force)`) };
  try {
    if (!template) await setup?.(database.url);
  } catch (error) {
    await database.drop();
    throw error;
  }
  return database;
}

/** Resolves once a statement on the database at `url` waits on a lock, so a test can order a commit after it. */
export async function untilWaitingOnLock(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (let tries = 0; tries < 500; tries++) {
      const { rows } = await client.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("no statement waited on a lock within 5 s");
  } finally {
    await client.end();
  }
}
