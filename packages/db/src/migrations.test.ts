import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import journal from "../drizzle/meta/_journal.json";
import { migrate } from "./migrate";
import { migrationCount } from "./migrations";
import { createDatabase, type Database } from "./pool";
import { prFailureQuestion, StoredPrFailure } from "@factory/events";
import { drainBoardFacts } from "./board-facts";
import { rebuild } from "./projections";
import { QuestionRow } from "./question";
import { ownerBinding } from "./schema";

describeDb("migrations", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 1);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  test("counts every journal entry once, even after a second migrate", async () => {
    expect(await migrationCount(pg.db)).toBe(journal.entries.length);
    await migrate(database.url);
    expect(await migrationCount(pg.db)).toBe(journal.entries.length);
  });

  test("owner_binding holds at most one row", async () => {
    await pg.db.insert(ownerBinding).values({ userId: "owner1", email: "octocat@example.test" });
    await expect(pg.db.insert(ownerBinding).values({ userId: "owner2", email: "hubot@example.test" }).execute()).rejects.toMatchObject({ cause: { constraint: "owner_binding_pkey" } });
    await expect(pg.db.insert(ownerBinding).values({ singleton: false, userId: "owner2", email: "hubot@example.test" }).execute()).rejects.toMatchObject({ cause: { constraint: "owner_binding_one_row" } });
    expect(await pg.db.select().from(ownerBinding)).toMatchObject([{ userId: "owner1", email: "octocat@example.test" }]);
  });
});

describeDb("migrations one deploy at a time", () => {
  test("each migration applies on a database already at the one before it", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      for (const [index, entry] of journal.entries.entries()) {
        copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
        writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }));
        await migrate(database.url, { migrationsFolder: staged }).catch((error: unknown) => {
          throw new Error(`${entry.tag} fails on a database at the migration before it`, { cause: error });
        });
      }
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  }, 60_000);

  test("0014 fails the building rows a pre-lease builder left, so the one-building index applies", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      const lease = journal.entries.findIndex((entry) => entry.tag === "0014_base_snapshot_lease");
      stage(journal.entries.slice(0, lease));
      await migrate(database.url, { migrationsFolder: staged });
      const hash = "a".repeat(64);
      await client.query(
        `insert into base_snapshots (id, provision_hash, sandbox_group_id) values ('base_00000000-0000-0000-0000-000000000001', $1, 'sbg-1'), ('base_00000000-0000-0000-0000-000000000002', $1, 'sbg-1'), ('base_00000000-0000-0000-0000-000000000003', $1, null)`,
        [hash],
      );

      stage(journal.entries.slice(0, lease + 1));
      await migrate(database.url, { migrationsFolder: staged });

      const { rows } = await client.query("select status, error from base_snapshots order by id");
      expect(rows).toEqual([1, 2, 3].map(() => ({ status: "failed", error: expect.stringContaining("abandoned at migration 0014") })));
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });

  test("0016 backfills the question of every job already waiting, agent or factory, exactly as db:rebuild sets it", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0016_jobs_question")));
      await migrate(database.url, { migrationsFolder: staged });
      const event = (stream: string, version: number, job: string, type: string, payload: unknown) =>
        client.query("insert into events (stream, stream_version, job, type, version, source, payload) values ($1, $2, $3, $4, 1, 'test', $5)", [stream, version, job, type, payload]);
      async function waitingJob(name: string, moveId: string, before: (job: string) => Promise<unknown>) {
        const job = `dashboard:${name}`;
        await event(`job:${job}`, 1, job, "job.claimed", { key: `d-${name}`, title: name, repo: "acme/web" });
        await event(`attempt:${job}#1`, 1, job, "attempt.started", {});
        await before(job);
        const at = new Date().toISOString();
        await event(`job:${job}`, 2, job, "job.stage_changed", { from: "queued", to: "waiting", cause: moveId.slice(0, moveId.indexOf(":")), move_id: moveId, at });
        await client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, stage_event_id, attempt) values ($1, 'dashboard', $2, $3, 'acme/web', 'waiting', $4, $5, 1)", [job, `d-${name}`, name, at, moveId]);
        await client.query("insert into attempts (job, n) values ($1, 1)", [job]);
      }
      const turn = (name: string) => `turn_${name.replace(/[^a-z]/g, "")}`;
      await waitingJob("agent", `report:${turn("agent")}:2`, (job) =>
        event(`turn:${turn("agent")}`, 2, job, "stage.reported", { stage: "waiting", summary: "two fit", question: { text: "Which name?", options: ["a", "b"] } }),
      );
      const laterThan0016 = new Set<string>(["base_not_merged", "unresolved_markers", "base_changes_workflows", "invalid_recipe"]);
      const reasons = StoredPrFailure.options.filter((reason) => !laterThan0016.has(reason));
      for (const reason of reasons) {
        await waitingJob(reason, `pr_result:waiting:${turn(reason)}`, (job) => event(`attempt:${job}#1`, 2, job, "pr.failed", { turn_id: turn(reason), reason, detail: `detail of ${reason}` }));
      }

      stage(journal.entries);
      await migrate(database.url, { migrationsFolder: staged });
      const questions = async () => Object.fromEntries((await client.query("select id, question from jobs order by id")).rows.map((r) => [r.id, r.question]));
      const backfilled = await questions();

      expect(backfilled["dashboard:agent"]).toMatchObject({ id: `q:${turn("agent")}:2`, source: "agent", text: "Which name?", options: ["a", "b"] });
      for (const reason of reasons) {
        const asked = backfilled[`dashboard:${reason}`];
        if (prFailureQuestion(reason, "") === null) expect(asked, `${reason} asks nothing`).toBeNull();
        else expect(asked, `${reason} gets the factory question`).toMatchObject({ id: `q:${turn(reason)}:pr`, source: "factory", options: [], text: prFailureQuestion(reason, `detail of ${reason}`) });
      }
      for (const row of Object.values(backfilled)) if (row !== null) expect(QuestionRow.safeParse(row).success, "a backfilled row parses as jobs.question").toBe(true);

      const replayed = createDatabase(database.url, 1);
      try {
        await rebuild(replayed.db);
      } finally {
        await replayed.end();
      }
      expect(await questions(), "db:rebuild gives every job the question the backfill gave it").toEqual(backfilled);
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });

  test("0031 registers the repo of every job already claimed, and from then on a job needs a registered repo, also through db:rebuild", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    const project = (name: string, repo: string) => client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, attempt) values ($1, 'dashboard', $2, $3, $4, 'queued', now(), 0)", [`dashboard:${name}`, `d-${name}`, name, repo]);
    const claim = async (name: string, repo: string) => {
      const job = `dashboard:${name}`;
      await client.query("insert into events (stream, stream_version, job, type, version, source, payload) values ($1, 1, $2, 'job.claimed', 1, 'test', $3)", [`job:${job}`, job, { key: `d-${name}`, title: name, repo }]);
      await project(name, repo);
    };
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0031_repos")));
      await migrate(database.url, { migrationsFolder: staged });
      await claim("one", "acme/web");
      await claim("two", "acme/web");
      await claim("three", "acme/api");

      stage(journal.entries);
      await migrate(database.url, { migrationsFolder: staged });
      const registered = async () => (await client.query("select full_name, enabled, autonomy from repos order by full_name")).rows;
      expect(await registered()).toEqual([
        { full_name: "acme/api", enabled: true, autonomy: "auto" },
        { full_name: "acme/web", enabled: true, autonomy: "auto" },
      ]);
      const four = client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, attempt, claimed_at) values ('dashboard:four', 'dashboard', 'd-four', 'four', 'acme/unknown', 'queued', now(), 0, now())");
      await expect(four).rejects.toMatchObject({ constraint: "jobs_repo_repos_full_name_fk" });

      const replayed = createDatabase(database.url, 1);
      try {
        expect(await rebuild(replayed.db), "db:rebuild truncates jobs, keeps repos, and replays every claim").toBe(3);
      } finally {
        await replayed.end();
      }
      expect(await registered()).toHaveLength(2);
      expect((await client.query("select id, repo from jobs order by id")).rows).toEqual([
        { id: "dashboard:one", repo: "acme/web" },
        { id: "dashboard:three", repo: "acme/api" },
        { id: "dashboard:two", repo: "acme/web" },
      ]);
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });
  test("0044 backfills each job's claimed_at from its job.claimed, exactly as db:rebuild sets it", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0044_jobs_claimed_at")));
      await migrate(database.url, { migrationsFolder: staged });
      await client.query("insert into repos (full_name) values ('acme/web')");
      const claims = { "dashboard:old": "2026-11-01T09:00:00.123456Z", "dashboard:new": "2026-12-07T17:30:00.456789Z" };
      for (const [job, at] of Object.entries(claims)) {
        await client.query("insert into events (stream, stream_version, job, type, version, source, payload, created_at) values ($1, 1, $2, 'job.claimed', 1, 'test', $3, $4)", [`job:${job}`, job, { key: job, title: job, repo: "acme/web" }, at]);
        await client.query("insert into events (stream, stream_version, job, type, version, source, payload) values ($1, 2, $2, 'job.stage_changed', 1, 'test', $3)", [`job:${job}`, job, { from: "queued", to: "triage", cause: "report", move_id: `m-${job}`, at: new Date().toISOString() }]);
        await client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, attempt) values ($1, 'dashboard', $1, $1, 'acme/web', 'triage', now(), 0)", [job]);
      }

      stage(journal.entries);
      await migrate(database.url, { migrationsFolder: staged });
      const claimed = async () => Object.fromEntries((await client.query("select id, to_char(claimed_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as at from jobs order by id")).rows.map((r) => [r.id, r.at]));
      const backfilled = await claimed();
      expect(backfilled, "the projection keeps a JavaScript Date's milliseconds, so the backfill drops the microseconds").toEqual({ "dashboard:old": "2026-11-01T09:00:00.123000Z", "dashboard:new": "2026-12-07T17:30:00.456000Z" });

      const replayed = createDatabase(database.url, 1);
      try {
        await rebuild(replayed.db);
      } finally {
        await replayed.end();
      }
      expect(await claimed(), "db:rebuild gives every job the claimed_at the backfill gave it").toEqual(backfilled);
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });

  test("0061 backfills each job's pr_mergeable from its current attempt's last pr.observed, exactly as db:rebuild sets it", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0061_pr_mergeable_backfill")));
      await migrate(database.url, { migrationsFolder: staged });
      await client.query("insert into repos (full_name) values ('acme/web')");
      const observed = (attempt: number, mergeable: string) => ({
        attempt,
        fingerprint: "0".repeat(16),
        head_owned: true,
        observation: {
          number: 7, state: "open", draft: false, headSha: "a".repeat(40), baseRef: "main", author: "marshal-factory[bot]", mergedSha: null, mergedBy: null, mergeable,
          checks: { kind: "read", value: { kind: "success", names: ["test"] } }, bugbot: { state: "pending" }, reviews: [], files: [], filesTruncated: false,
        },
      });
      const logs: Record<string, { attempt: number; facts: [stream: "job" | number, type: string, payload: unknown][] }> = {
        "dashboard:retried": {
          attempt: 2,
          facts: [[1, "attempt.started", {}], ["job", "pr.observed", observed(1, "conflicting")], [2, "attempt.started", {}], ["job", "pr.observed", observed(2, "mergeable")], ["job", "pr.observed", observed(2, "unknown")], ["job", "pr.observed", observed(1, "conflicting")]],
        },
        "dashboard:conflicting": { attempt: 1, facts: [[1, "attempt.started", {}], ["job", "pr.observed", observed(1, "conflicting")]] },
        "dashboard:unseen": { attempt: 1, facts: [[1, "attempt.started", {}]] },
      };
      for (const [job, { attempt, facts }] of Object.entries(logs)) {
        const versions = new Map<string, number>();
        const event = async (stream: string, type: string, payload: unknown) => {
          const version = (versions.get(stream) ?? 0) + 1;
          versions.set(stream, version);
          await client.query("insert into events (stream, stream_version, job, type, version, source, payload) values ($1, $2, $3, $4, 1, 'test', $5)", [stream, version, job, type, payload]);
        };
        await event(`job:${job}`, "job.claimed", { key: job, title: job, repo: "acme/web" });
        for (const [stream, type, payload] of facts) await event(stream === "job" ? `job:${job}` : `attempt:${job}#${stream}`, type, payload);
        await client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, attempt, claimed_at) values ($1, 'dashboard', $1, $1, 'acme/web', 'pr', now(), $2, now())", [job, attempt]);
        for (let n = 1; n <= attempt; n++) await client.query("insert into attempts (job, n) values ($1, $2)", [job, n]);
      }

      stage(journal.entries);
      await migrate(database.url, { migrationsFolder: staged });
      const mergeable = async () => Object.fromEntries((await client.query("select id, pr_mergeable from jobs order by id")).rows.map((r) => [r.id, r.pr_mergeable]));
      const backfilled = await mergeable();
      expect(backfilled, "a late observation of an earlier attempt changes nothing").toEqual({ "dashboard:conflicting": "conflicting", "dashboard:retried": "unknown", "dashboard:unseen": null });

      const replayed = createDatabase(database.url, 1);
      try {
        await rebuild(replayed.db);
      } finally {
        await replayed.end();
      }
      expect(await mergeable(), "db:rebuild gives every job the pr_mergeable the backfill gave it").toEqual(backfilled);
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });

  test("0061 keeps the pr_mergeable that the old deploy projects while the backfill runs", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    const oldDeploy = new pg.Client({ connectionString: database.url });
    await client.connect();
    await oldDeploy.connect();
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0061_pr_mergeable_backfill")));
      await migrate(database.url, { migrationsFolder: staged });
      const job = "dashboard:racing";
      const observed = (mergeable: string) => ({
        attempt: 1,
        fingerprint: "0".repeat(16),
        head_owned: true,
        observation: {
          number: 7, state: "open", draft: false, headSha: "a".repeat(40), baseRef: "main", author: "marshal-factory[bot]", mergedSha: null, mergedBy: null, mergeable,
          checks: { kind: "read", value: { kind: "success", names: ["test"] } }, bugbot: { state: "pending" }, reviews: [], files: [], filesTruncated: false,
        },
      });
      const event = (db: pg.Client, stream: string, version: number, type: string, payload: unknown) =>
        db.query("insert into events (stream, stream_version, job, type, version, source, payload) values ($1, $2, $3, $4, 1, 'test', $5)", [stream, version, job, type, payload]);
      await client.query("insert into repos (full_name) values ('acme/web')");
      await event(client, `job:${job}`, 1, "job.claimed", { key: job, title: job, repo: "acme/web" });
      await event(client, `attempt:${job}#1`, 1, "attempt.started", {});
      await event(client, `job:${job}`, 2, "pr.observed", observed("conflicting"));
      await client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, attempt, claimed_at) values ($1, 'dashboard', $1, $1, 'acme/web', 'pr', now(), 1, now())", [job]);
      await client.query("insert into attempts (job, n) values ($1, 1)", [job]);

      await oldDeploy.query("begin");
      await event(oldDeploy, `job:${job}`, 3, "pr.observed", observed("mergeable"));
      await oldDeploy.query("update jobs set pr_mergeable = 'mergeable' where id = $1", [job]);
      stage(journal.entries);
      const migrating = migrate(database.url, { migrationsFolder: staged });
      await sleep(1_000);
      await oldDeploy.query("commit");
      await migrating;

      const mergeable = async () => (await client.query("select pr_mergeable from jobs where id = $1", [job])).rows[0]?.pr_mergeable;
      expect(await mergeable(), "the backfill does not write the older observation over the newer one").toBe("mergeable");
      const replayed = createDatabase(database.url, 1);
      try {
        await rebuild(replayed.db);
      } finally {
        await replayed.end();
      }
      expect(await mergeable(), "db:rebuild agrees").toBe("mergeable");
    } finally {
      await oldDeploy.end();
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  }, 30_000);

  test("0058 rewrites the scratch workspace question of every waiting job to the current text, short sha included, exactly as db:rebuild sets it", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0058_scratch_question_text")));
      await migrate(database.url, { migrationsFolder: staged });
      await client.query("insert into repos (full_name) values ('acme/web')");
      const sha = "0123456789abcdef0123456789abcdef01234567";
      const failures = { scratch: { reason: "scratch_workspace", detail: `the base ${sha} exists only in the sandbox` }, files: { reason: "no_changes", detail: "nothing staged" } } as const;
      const oldText = {
        scratch: `No PR: the turn ran in a scratch workspace with no GitHub base (the base ${sha} exists only in the sandbox). This job ran without a GitHub checkout, so there is no branch to open a PR from.`,
        files: prFailureQuestion("no_changes", "nothing staged"),
      };
      for (const [name, failure] of Object.entries(failures) as [keyof typeof failures, (typeof failures)[keyof typeof failures]][]) {
        const job = `dashboard:${name}`;
        const turn = `turn_${name}`;
        const at = "2026-12-01T10:00:00.000Z";
        const insert = (stream: string, version: number, type: string, payload: unknown) =>
          client.query("insert into events (stream, stream_version, job, type, version, source, payload, created_at) values ($1, $2, $3, $4, 1, 'test', $5, $6)", [stream, version, job, type, payload, at]);
        await insert(`job:${job}`, 1, "job.claimed", { key: `d-${name}`, title: name, repo: "acme/web" });
        await insert(`attempt:${job}#1`, 1, "attempt.started", {});
        await insert(`attempt:${job}#1`, 2, "pr.failed", { turn_id: turn, ...failure });
        await insert(`job:${job}`, 2, "job.stage_changed", { from: "queued", to: "waiting", cause: "pr_result", move_id: `pr_result:waiting:${turn}`, at });
        const question = { id: `q:${turn}:pr`, source: "factory", text: oldText[name], options: [], turn, asked_at: at };
        await client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, stage_event_id, attempt, claimed_at, question) values ($1, 'dashboard', $2, $3, 'acme/web', 'waiting', $4, $5, 1, $4, $6)", [job, `d-${name}`, name, at, `pr_result:waiting:${turn}`, question]);
        await client.query("insert into attempts (job, n) values ($1, 1)", [job]);
      }

      stage(journal.entries);
      await migrate(database.url, { migrationsFolder: staged });
      const questions = async () => Object.fromEntries((await client.query("select id, question from jobs order by id")).rows.map((r) => [r.id, r.question]));
      const migrated = await questions();
      expect(migrated["dashboard:scratch"].text).toBe(prFailureQuestion("scratch_workspace", failures.scratch.detail));
      expect(migrated["dashboard:scratch"].text).toContain("the base 0123456 exists");
      expect(migrated["dashboard:files"].text, "other reasons keep their text").toBe(oldText.files);

      const replayed = createDatabase(database.url, 1);
      try {
        await rebuild(replayed.db);
      } finally {
        await replayed.end();
      }
      expect(await questions(), "db:rebuild gives every job the question the migration gave it").toEqual(migrated);
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });

  test("0060 backfills every board fact the board read scanned events for, and db:migrate refolds the PR facts, exactly as db:rebuild folds them", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0060_board_facts")));
      await migrate(database.url, { migrationsFolder: staged });
      await client.query("insert into repos (full_name) values ('acme/web')");
      const busy = "dashboard:busy";
      const quiet = "dashboard:quiet";
      const [t1, t2] = ["turn_busy_1", "turn_busy_2"];
      const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute, 0, 123)).toISOString();
      const versions = new Map<string, number>();
      const insert = async (stream: string, job: string, type: string, payload: unknown, minute: number) => {
        const version = (versions.get(stream) ?? 0) + 1;
        versions.set(stream, version);
        await client.query("insert into events (stream, stream_version, job, type, version, source, payload, created_at) values ($1, $2, $3, $4, 1, 'test', $5, $6)", [stream, version, job, type, payload, at(minute)]);
      };
      const attempt = `attempt:${busy}#1`;
      await insert(`job:${busy}`, busy, "job.claimed", { key: "d-busy", title: "busy", repo: "acme/web" }, 0);
      await insert(`job:${quiet}`, quiet, "job.claimed", { key: "d-quiet", title: "quiet", repo: "acme/web" }, 0);
      await insert(attempt, busy, "attempt.started", {}, 1);
      await insert(attempt, busy, "sandbox.reserved", { name: "fx-busy" }, 2);
      await insert(attempt, busy, "sandbox.attached", { name: "fx-busy", sandbox_id: "sbx-busy", snapshot_id: "snp-busy" }, 3);
      await insert(attempt, busy, "workspace.prepared", { path: "/workspace/busy", base_sha: "a".repeat(40), mode: "scratch" }, 4);
      await insert(attempt, busy, "workspace.set_up", { ok: false, exit_code: 2, step: "first step", excerpt: "x" }, 5);
      await insert(attempt, busy, "workspace.set_up", { ok: false, exit_code: null, step: "second step", excerpt: "y" }, 6);
      await insert(attempt, busy, "turn.requested", { turn_id: t1, n: 1, kind: "start", prompt: "go", model: null }, 7);
      await insert(attempt, busy, "turn.started", { turn_id: t1, run_id: "trn-1", sandbox_id: "sbx-busy", deadline: at(60) }, 8);
      await insert(attempt, busy, "turn.ended", { turn_id: t1, outcome: "done", last_seq: 0, cost_usd: null }, 9);
      await insert(attempt, busy, "pr.dispatched", { turn_id: t1, request_seq: null, run_id: "trn-pr1" }, 10);
      await insert(attempt, busy, "pr.failed", { turn_id: t1, reason: "open_failed", detail: "boom" }, 11);
      await insert(attempt, busy, "pr.dispatched", { turn_id: t1, request_seq: null, run_id: "trn-pr2", generation: 2 }, 12);
      await insert(attempt, busy, "command.requested", { id: `cmd_${"a".repeat(24)}`, text: "ls", by: "user:owner", request_id: "00000000-0000-4000-8000-000000000001" }, 13);
      await insert(attempt, busy, "turn.requested", { turn_id: t2, n: 2, kind: "steer", prompt: "more", model: null }, 14);
      await insert(attempt, busy, "pr.failed", { turn_id: t2, reason: "not_installed", detail: "install it" }, 15);
      await insert(`job:${busy}`, busy, "sandbox.released", { attempt: 1, sandbox_id: "sbx-busy" }, 16);
      for (const job of [busy, quiet]) await client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, attempt, claimed_at) values ($1, 'dashboard', $1, $1, 'acme/web', 'queued', $2, $3, $2)", [job, at(0), job === busy ? 1 : 0]);
      await client.query("insert into attempts (job, n, sandbox_name, sandbox_id, snapshot_id, workspace_path, base_sha) values ($1, 1, 'fx-busy', 'sbx-busy', 'snp-busy', '/workspace/busy', $2)", [busy, "a".repeat(40)]);
      await client.query("insert into turns (id, job, attempt, n, kind, prompt, state, run_id, sandbox_id, deadline, outcome, last_seq, requested_at, started_at, ended_at) values ($1, $2, 1, 1, 'start', 'go', 'done', 'trn-1', 'sbx-busy', $3, 'done', 0, $4, $5, $6)", [t1, busy, at(60), at(7), at(8), at(9)]);
      await client.query("insert into turns (id, job, attempt, n, kind, prompt, state, requested_at) values ($1, $2, 1, 2, 'steer', 'more', 'pending', $3)", [t2, busy, at(14)]);

      stage(journal.entries);
      await migrate(database.url, { migrationsFolder: staged });
      const migrated = createDatabase(database.url, 1);
      try {
        expect(await drainBoardFacts(migrated.db), "db:migrate refolds the attempt whose PR facts 0060 flagged").toEqual({ repaired: 1, busy: 0, left: 0 });
      } finally {
        await migrated.end();
      }
      const facts = async () => ({
        jobs: (await client.query("select id, claim_tx::text = (select tx::text from events where stream = 'job:' || jobs.id and type = 'job.claimed') as claim_tx, to_char(turn_activity_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US') as turn_activity_at, facts_version from jobs order by id")).rows,
        attempts: (await client.query("select job, n, sandbox_released, pr_dispatched, has_commands, setup_step, setup_exit_code, facts_version from attempts order by job, n")).rows,
        turns: (await client.query("select id, pr_fold from turns order by id")).rows,
      });
      const backfilled = await facts();
      expect(backfilled).toEqual({
        jobs: [
          { id: busy, claim_tx: true, turn_activity_at: "2026-12-01T10:14:00.123000", facts_version: 2 },
          { id: quiet, claim_tx: true, turn_activity_at: null, facts_version: 1 },
        ],
        attempts: [{ job: busy, n: 1, sandbox_released: true, pr_dispatched: true, has_commands: true, setup_step: "first step", setup_exit_code: 2, facts_version: 15 }],
        turns: [
          { id: t1, pr_fold: { state: "in_flight", failure: null, latest: { generation: 2, runId: "trn-pr2" }, failedRuns: {}, dispatchedRuns: ["trn-pr1", "trn-pr2"] } },
          { id: t2, pr_fold: { state: "failed", failure: "not_installed", latest: null, failedRuns: {}, dispatchedRuns: [] } },
        ],
      });

      const replayed = createDatabase(database.url, 1);
      try {
        await rebuild(replayed.db);
      } finally {
        await replayed.end();
      }
      expect(await facts(), "db:rebuild folds every fact to the value the backfill gave it").toEqual(backfilled);
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });

  test("0043 backfills each turn's tokens from its last driver.finished, zeros as unknown, exactly as db:rebuild sets them", async () => {
    const database = await freshDatabase({});
    const source = fileURLToPath(new URL("../drizzle", import.meta.url));
    const staged = mkdtempSync(join(tmpdir(), "factory-migrations-"));
    mkdirSync(join(staged, "meta"));
    const stage = (entries: typeof journal.entries) => {
      for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(staged, `${entry.tag}.sql`));
      writeFileSync(join(staged, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    };
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      stage(journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === "0043_turns_tokens")));
      await migrate(database.url, { migrationsFolder: staged });
      const job = "dashboard:tokens";
      let attemptVersion = 1;
      const event = (stream: string, version: number, type: string, payload: unknown) =>
        client.query("insert into events (stream, stream_version, job, type, version, source, payload) values ($1, $2, $3, $4, 1, 'test', $5)", [stream, version, job, type, payload]);
      await client.query("insert into repos (full_name) values ('acme/web')");
      await event(`job:${job}`, 1, "job.claimed", { key: "d-tokens", title: "tokens", repo: "acme/web" });
      await client.query("insert into jobs (id, source, key, title, repo, stage, stage_at, attempt) values ($1, 'dashboard', 'd-tokens', 'tokens', 'acme/web', 'queued', now(), 1)", [job]);
      await event(`attempt:${job}#1`, attemptVersion, "attempt.started", {});
      await client.query("insert into attempts (job, n) values ($1, 1)", [job]);
      const finished = (input: number, output: number) => ({ stop: "end_turn", stopped_by: null, tokens: { input, output, cache_read: input && 3, cache_write: input && 4 }, error: null });
      const reports: Record<string, [number, number][]> = { turn_once: [[10, 20]], turn_zeroed: [[10, 20], [0, 0]], turn_zero: [[0, 0]], turn_silent: [], turn_late: [[0, 0], [5, 6]] };
      for (const [n, [turn, finishes]] of Object.entries(reports).entries()) {
        await event(`attempt:${job}#1`, ++attemptVersion, "turn.requested", { turn_id: turn, n: n + 1, kind: "start", prompt: "go", model: null });
        await client.query("insert into turns (id, job, attempt, n, kind, prompt, state, requested_at) values ($1, $2, 1, $3, 'start', 'go', 'pending', now())", [turn, job, n + 1]);
        for (const [i, [input, output]] of finishes.entries()) await event(`turn:${turn}`, i + 1, "driver.finished", finished(input, output));
      }

      stage(journal.entries);
      await migrate(database.url, { migrationsFolder: staged });
      const tokens = async () => (await client.query("select id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens from turns order by id")).rows;
      const backfilled = await tokens();
      expect(backfilled).toEqual([
        { id: "turn_late", input_tokens: "5", output_tokens: "6", cache_read_tokens: "3", cache_write_tokens: "4" },
        { id: "turn_once", input_tokens: "10", output_tokens: "20", cache_read_tokens: "3", cache_write_tokens: "4" },
        { id: "turn_silent", input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null },
        { id: "turn_zero", input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null },
        { id: "turn_zeroed", input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null },
      ]);

      const replayed = createDatabase(database.url, 1);
      try {
        await rebuild(replayed.db);
      } finally {
        await replayed.end();
      }
      expect(await tokens(), "db:rebuild gives every turn the tokens the backfill gave it").toEqual(backfilled);
    } finally {
      await client.end();
      rmSync(staged, { recursive: true, force: true });
      await database.drop();
    }
  });
});
