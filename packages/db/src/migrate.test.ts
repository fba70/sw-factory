import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "@factory/testing/test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import journal from "../drizzle/meta/_journal.json";
import { migrate } from "./migrate";
import { awaitSchema, SchemaBehind, schemaCurrent } from "./migrations";
import { createDatabase } from "./pool";

const folders: string[] = [];

/** A migrations folder in drizzle-kit's layout: one SQL file per migration and a journal. */
function migrationsFolder(migrations: string[][]): string {
  const folder = mkdtempSync(join(tmpdir(), "factory-migrate-"));
  folders.push(folder);
  mkdirSync(join(folder, "meta"));
  const entries = migrations.map((statements, idx) => {
    const tag = `${String(idx).padStart(4, "0")}_step`;
    writeFileSync(join(folder, `${tag}.sql`), statements.join("\n--> statement-breakpoint\n"));
    return { idx, version: "7", when: 1_000 + idx, tag, breakpoints: true };
  });
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ version: "7", dialect: "postgresql", entries }));
  return folder;
}

describeDb("migrate on a live database", () => {
  let database: TestDatabase;
  const clients: pg.Client[] = [];
  const connect = async () => {
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    clients.push(client);
    return client;
  };

  beforeEach(async () => {
    database = await freshDatabase({});
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) await client.end();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
    await database?.drop();
  });

  test("a migration waiting behind a long reader times out and retries instead of queueing every write behind it", async () => {
    const table = ["create table notes (id int)"];
    await migrate(database.url, { migrationsFolder: migrationsFolder([table]) });
    const reader = await connect();
    await reader.query("begin");
    await reader.query("select * from notes");

    const migrating = migrate(database.url, { migrationsFolder: migrationsFolder([table, ["alter table notes add column body text"]]), lockTimeoutMs: 200, attempts: 30, backoffMs: 100 });
    await sleep(300);
    const writer = await connect();
    const started = performance.now();
    await writer.query("insert into notes (id) values (1)");
    expect(performance.now() - started, "the write waits at most one lock timeout").toBeLessThan(1_000);

    await sleep(1_000);
    await reader.query("commit");
    await migrating;
    expect((await writer.query("select column_name from information_schema.columns where table_name = 'notes' order by column_name")).rows.map((r) => r.column_name)).toEqual(["body", "id"]);
  }, 20_000);

  test("gives up after its last attempt and leaves the migration unapplied", async () => {
    const table = ["create table notes (id int)"];
    await migrate(database.url, { migrationsFolder: migrationsFolder([table]) });
    const reader = await connect();
    await reader.query("begin");
    await reader.query("select * from notes");
    await expect(migrate(database.url, { migrationsFolder: migrationsFolder([table, ["alter table notes add column body text"]]), lockTimeoutMs: 50, attempts: 2, backoffMs: 10 })).rejects.toMatchObject({ code: "55P03" });
    await reader.query("commit");
    expect((await reader.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n).toBe(1);
  });

  test("builds an index CONCURRENTLY outside a transaction, and a rerun after a failed build converges", async () => {
    const folder = migrationsFolder([
      ["create table notes (id int)", "insert into notes values (1), (1)"],
      ['DROP INDEX CONCURRENTLY IF EXISTS "notes_id"', 'CREATE UNIQUE INDEX CONCURRENTLY "notes_id" ON "notes" USING btree ("id")'],
    ]);
    await expect(migrate(database.url, { migrationsFolder: folder })).rejects.toMatchObject({ code: "23505" });
    const client = await connect();
    const index = () => client.query("select indisvalid from pg_index where indexrelid = to_regclass('notes_id')").then((r) => r.rows);
    expect(await index(), "the failed build leaves an invalid index").toEqual([{ indisvalid: false }]);
    expect((await client.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n).toBe(1);

    await client.query("delete from notes where ctid = (select min(ctid) from notes)");
    await migrate(database.url, { migrationsFolder: folder });
    expect(await index()).toEqual([{ indisvalid: true }]);
    expect((await client.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n).toBe(2);
  });

  test("a workflow task's schema check waits, then fails, and never migrates", async () => {
    const pool = createDatabase(database.url, 1);
    try {
      expect(await schemaCurrent(pool.pool)).toBe(false);
      await expect(awaitSchema(pool.pool, { waitMs: 300, everyMs: 100 })).rejects.toBeInstanceOf(SchemaBehind);
      expect((await pool.pool.query("select to_regclass('drizzle.__drizzle_migrations') as t")).rows[0].t).toBeNull();
      await migrate(database.url);
      expect(await schemaCurrent(pool.pool)).toBe(true);
      await awaitSchema(pool.pool, { waitMs: 0 });
    } finally {
      await pool.end();
    }
  }, 60_000);
});

const INDEX_STATEMENT = /\b(?:create\s+(?:unique\s+)?index|drop\s+index)\s+(concurrently\s+)?(?:if\s+(?:not\s+)?exists\s+)?"?(\w+)"?([^;]*)/i;

/** A statement that builds or drops an index on events without CONCURRENTLY, which blocks every write for the whole build. */
function blocksEventWrites(statement: string): boolean {
  const match = INDEX_STATEMENT.exec(statement);
  if (!match || match[1]) return false;
  return /^events_/.test(match[2] ?? "") || /\bon\s+(?:"?public"?\.)?"?events"?[\s(]/i.test(match[3] ?? "");
}

const statementsOf = (tag: string) => readFileSync(join(fileURLToPath(new URL("../drizzle", import.meta.url)), `${tag}.sql`), "utf8").split("--> statement-breakpoint");

test("the check finds the blocking events_activity rebuild in 0056 and passes its concurrent rewrite", () => {
  expect(statementsOf("0056_workable_carlie_cooper").filter(blocksEventWrites)).toHaveLength(2);
  expect(blocksEventWrites('DROP INDEX CONCURRENTLY IF EXISTS "events_activity"')).toBe(false);
  expect(blocksEventWrites('CREATE INDEX CONCURRENTLY "events_activity_next" ON "events" USING btree ("seq")')).toBe(false);
  expect(blocksEventWrites('CREATE INDEX "turns_ended_at" ON "turns" USING btree ("ended_at")')).toBe(false);
});

test("every migration after 0059 that adds or drops an index on events does it CONCURRENTLY", () => {
  const baseline = journal.entries.findIndex((entry) => entry.tag === "0059_outgoing_alex_wilder");
  const blocking = journal.entries.slice(baseline + 1).flatMap((entry) => statementsOf(entry.tag).filter(blocksEventWrites).map((statement) => `${entry.tag}: ${statement.trim()}`));
  expect(blocking).toEqual([]);
});
