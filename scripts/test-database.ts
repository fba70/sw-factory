// The test runner's own database work: `create` prints the name of a migrated template, and `drop <name>` removes it.
import { migrate } from "@factory/db/migrate";
import { freshDatabase, TEST_DATABASE_PREFIX } from "@factory/testing";
import pg from "pg";

/** Longer than any test run, so a sweep never takes a database from a run that is still going. */
const ABANDONED_AFTER_S = 3 * 60 * 60;

async function drop(names: readonly string[]): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  try {
    for (const name of names) await client.query(`drop database if exists ${client.escapeIdentifier(name)} with (force)`);
  } finally {
    await client.end();
  }
}

/** Postgres copies a database only while nobody is connected to it, and Neon's own services connect to one after a while. */
async function refuseConnections(name: string): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(`alter database ${client.escapeIdentifier(name)} with allow_connections false`);
  } finally {
    await client.end();
  }
}

async function abandoned(): Promise<string[]> {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>("select datname from pg_database where starts_with(datname, $1)", [TEST_DATABASE_PREFIX]);
    const oldest = Date.now() / 1000 - ABANDONED_AFTER_S;
    return rows.map((row) => row.datname).filter((name) => Number(/^\d+(?=_)/.exec(name.slice(TEST_DATABASE_PREFIX.length))?.[0] ?? 0) < oldest);
  } finally {
    await client.end();
  }
}

const [command, name] = process.argv.slice(2);
if (command === "create") {
  await drop(await abandoned());
  const template = await freshDatabase({ setup: migrate });
  const name = new URL(template.url).pathname.slice(1);
  await refuseConnections(name);
  console.log(name);
} else if (command === "drop" && name?.startsWith(TEST_DATABASE_PREFIX)) await drop([name]);
else throw new Error("usage: test-database.ts create | drop <test database>");
