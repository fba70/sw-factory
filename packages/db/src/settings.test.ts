import { actorOf, DEFAULT_SETTINGS, type WorkspaceSettings } from "@factory/core";
import { describeDb, freshDatabase, RUN_TS, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, test } from "@factory/testing/test";
import { eq } from "drizzle-orm";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { listActivity } from "./activity";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { events, settings } from "./schema";
import { changeSettings, loadSettings, loadSettingsRevision } from "./settings";
import { SETTINGS_STREAM } from "./streams";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const run = promisify(execFile);
const OWNER = actorOf("owner1");

describeDb("workspace settings on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });
  beforeEach(async () => {
    await pg.db.delete(settings);
    await pg.db.delete(events).where(eq(events.stream, SETTINGS_STREAM));
  });

  const facts = () => pg.db.select({ payload: events.payload, key: events.idempotencyKey, version: events.streamVersion }).from(events).where(eq(events.stream, SETTINGS_STREAM)).orderBy(events.seq);

  test("without a row the factory runs on the defaults", async () => {
    expect(await loadSettings(pg.db)).toEqual(DEFAULT_SETTINGS);
  });

  test("db:migrate creates the row from FACTORY_MAX_RUNNING_JOBS once, and a later deploy keeps the owner's value", async () => {
    const env = { ...process.env, DATABASE_URL: database.url, FACTORY_MAX_RUNNING_JOBS: "7" };
    expect((await run(RUN_TS[0], [...RUN_TS.slice(1), CLI, "migrate"], { env })).stdout).toBe("migrations applied\nsettings created with 7 running jobs\n");
    expect(await loadSettings(pg.db)).toEqual({ ...DEFAULT_SETTINGS, maxRunning: 7 });
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 2 }, by: OWNER, requestId: randomUUID() })).toBe("changed");
    expect((await run(RUN_TS[0], [...RUN_TS.slice(1), CLI, "migrate"], { env: { ...env, FACTORY_MAX_RUNNING_JOBS: "9" } })).stdout).toBe("migrations applied\n");
    expect((await loadSettings(pg.db)).maxRunning).toBe(2);
  });

  test("a save writes the row and one settings.changed naming only what changed", async () => {
    const next: WorkspaceSettings = { ...DEFAULT_SETTINGS, defaultHarness: "codex", defaultModel: "gpt-6.2-sol" };
    const requestId = randomUUID();
    expect(await changeSettings(pg.db, { next, by: OWNER, requestId })).toBe("changed");
    expect(await loadSettings(pg.db)).toEqual(next);
    const [row] = await pg.db.select({ updatedBy: settings.updatedBy }).from(settings);
    expect(row?.updatedBy).toBe(OWNER);
    expect(await facts()).toEqual([
      {
        key: `settings.changed:${requestId}`,
        version: 1,
        payload: { by: OWNER, request_id: requestId, changes: { default_harness: { from: "claude", to: "codex" }, default_model: { from: null, to: "gpt-6.2-sol" } } },
      },
    ]);
  });

  test("a repeat of the same request writes nothing, even after a later change", async () => {
    const requestId = randomUUID();
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 5 }, by: OWNER, requestId })).toBe("changed");
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 4 }, by: OWNER, requestId: randomUUID() })).toBe("changed");
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 5 }, by: OWNER, requestId })).toBe("repeated");
    expect((await loadSettings(pg.db)).maxRunning).toBe(4);
    expect((await facts()).map((f) => f.version)).toEqual([1, 2]);
  });

  test("a save from a page loaded before another save is refused as stale and writes nothing", async () => {
    const { revision: loaded } = await loadSettingsRevision(pg.db);
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 7 }, by: OWNER, requestId: randomUUID(), basedOn: loaded })).toBe("changed");
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, computeUsdPerHour: 0.2 }, by: OWNER, requestId: randomUUID(), basedOn: loaded })).toBe("stale");
    expect(await loadSettings(pg.db)).toEqual({ ...DEFAULT_SETTINGS, maxRunning: 7 });
    expect((await facts()).map((f) => f.version)).toEqual([1]);
    const { revision: fresh } = await loadSettingsRevision(pg.db);
    expect(fresh).toBe(1);
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 7, computeUsdPerHour: 0.2 }, by: OWNER, requestId: randomUUID(), basedOn: fresh })).toBe("changed");
  });

  test("the settings and their revision come from one snapshot, with or without a row", async () => {
    expect(await loadSettingsRevision(pg.db)).toEqual({ settings: DEFAULT_SETTINGS, revision: 0 });
    await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 4 }, by: OWNER, requestId: randomUUID() });
    expect(await loadSettingsRevision(pg.db)).toEqual({ settings: { ...DEFAULT_SETTINGS, maxRunning: 4 }, revision: 1 });
    // Saves racing the read: whatever pair a read returns, its revision is the one its values were saved at.
    const saves = Array.from({ length: 12 }, (_, i) => changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 5 + i }, by: OWNER, requestId: randomUUID() }));
    const reads = Array.from({ length: 12 }, () => loadSettingsRevision(pg.db));
    const [pairs] = await Promise.all([Promise.all(reads), Promise.all(saves)]);
    const versionOf = new Map((await facts()).map((f) => [f.version, (f.payload as { changes: { max_running?: { to: number } } }).changes.max_running?.to]));
    for (const { settings, revision } of pairs) expect(versionOf.get(revision)).toBe(settings.maxRunning);
  });

  test("a repeated request reports repeated even after the revision moved on", async () => {
    const requestId = randomUUID();
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 5 }, by: OWNER, requestId, basedOn: 0 })).toBe("changed");
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 5 }, by: OWNER, requestId, basedOn: 0 })).toBe("repeated");
  });

  test("a save that changes nothing writes nothing", async () => {
    expect(await changeSettings(pg.db, { next: DEFAULT_SETTINGS, by: OWNER, requestId: randomUUID() })).toBe("unchanged");
    expect(await facts()).toEqual([]);
  });

  test("a model the harness does not offer is refused before anything is written", async () => {
    await expect(changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, defaultModel: "gpt-6.2-sol" }, by: OWNER, requestId: randomUUID() })).rejects.toThrow();
    expect(await facts()).toEqual([]);
  });

  test("the change shows in the activity log under settings, with what changed", async () => {
    await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 1 }, by: OWNER, requestId: randomUUID() });
    const [entry] = (await listActivity(pg.db, { limit: 1 })).entries;
    expect(entry).toMatchObject({ subject: { kind: "settings" }, action: "changed_settings", actor: OWNER, detail: "Max running jobs: 3 → 1" });
  });

  test("a new compute rate is stored and logged with its old and new price", async () => {
    const requestId = randomUUID();
    expect(await changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, computeUsdPerHour: 0.2 }, by: OWNER, requestId })).toBe("changed");
    expect((await loadSettings(pg.db)).computeUsdPerHour).toBe(0.2);
    expect((await facts()).map((f) => f.payload)).toEqual([{ by: OWNER, request_id: requestId, changes: { compute_usd_per_hour: { from: DEFAULT_SETTINGS.computeUsdPerHour, to: 0.2 } } }]);
    const [entry] = (await listActivity(pg.db, { limit: 1 })).entries;
    expect(entry).toMatchObject({ action: "changed_settings", detail: "Compute rate: $0.158/h → $0.200/h" });
  });

  test("a negative compute rate is refused before anything is written", async () => {
    await expect(changeSettings(pg.db, { next: { ...DEFAULT_SETTINGS, computeUsdPerHour: -1 }, by: OWNER, requestId: randomUUID() })).rejects.toThrow();
    expect(await facts()).toEqual([]);
  });
});
