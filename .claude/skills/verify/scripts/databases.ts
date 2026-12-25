/** A run's own database on the Neon server that the test suites use. Nothing here touches a database with another kind of name. */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { REPO_ROOT } from "./run";

const PREFIX = "sf_verify_";
const NAME = /^sf_verify_(\d+)_[0-9a-f]{12}$/;
/** Longer than a run is used, so a sweep never takes a database from a run that somebody still drives. */
const ABANDONED_AFTER_S = 12 * 60 * 60;

/** The direct address: live updates, migrations and connection options do not work on Neon's pooled one. */
function server(): string {
  const file = join(REPO_ROOT, ".env.local");
  if (!process.env.TEST_DATABASE_URL && existsSync(file)) process.loadEnvFile(file);
  const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;
  if (!url) throw new Error("verify needs TEST_DATABASE_URL, or DATABASE_URL_UNPOOLED in .env.local");
  return url;
}

async function onServer<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: server() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function createRunDatabase(): Promise<{ name: string; direct: string; pooled: string }> {
  const name = `${PREFIX}${Math.floor(Date.now() / 1000)}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await onServer((client) => client.query(`create database ${client.escapeIdentifier(name)}`));
  const url = new URL(server());
  url.pathname = `/${name}`;
  const pooled = new URL(url);
  // Neon answers for the same database on this second host name, which the deployed dashboard uses.
  if (url.hostname.endsWith(".neon.tech")) pooled.hostname = url.hostname.replace(/^[^.]+/, "$&-pooler");
  return { name, direct: url.href, pooled: pooled.href };
}

export async function dropRunDatabase(name: string): Promise<void> {
  if (!NAME.test(name)) throw new Error(`${name} is not a verify database`);
  await onServer((client) => client.query(`drop database if exists ${client.escapeIdentifier(name)} with (force)`));
}

export async function runDatabases(): Promise<string[]> {
  const { rows } = await onServer((client) => client.query<{ datname: string }>("select datname from pg_database where starts_with(datname, $1) order by 1", [PREFIX]));
  return rows.map((row) => row.datname).filter((name) => NAME.test(name));
}

/** Drops the databases of runs that nobody brought down. */
export async function sweepRunDatabases(): Promise<string[]> {
  const oldest = Date.now() / 1000 - ABANDONED_AFTER_S;
  const abandoned = (await runDatabases()).filter((name) => Number(NAME.exec(name)?.[1]) < oldest);
  for (const name of abandoned) await dropRunDatabase(name);
  return abandoned;
}
