import { RepoFullName, SCREENSHOT_REF_PREFIX } from "@factory/core";
import { prOpened } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import { claimJob } from "./jobs";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { recordedScreenshot } from "./screenshots";
import { insertEvents } from "./store";
import { attemptStream } from "./streams";

const web = RepoFullName.parse("acme/web");
const api = RepoFullName.parse("acme/api");

describeDb("recordedScreenshot on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, web);
    await seedRepo(pg.db, api);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  async function jobWithPr(repo: RepoFullName, blob: string | null) {
    const c = started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Restyle the header", repo, claimedBy: "owner" }, NO_LIMIT));
    const evidence = blob && {
      ref: `${SCREENSHOT_REF_PREFIX}${c.turn}/${"c".repeat(40)}`,
      commit_sha: "c".repeat(40),
      shots: [{ file: "home.png", caption: "The home page", blob_sha: blob, sha256: blob.slice(0, 32).repeat(2), bytes: 70, width: 1, height: 1 }],
      rejected: [],
    };
    const payload = { turn_id: c.turn, number: 7, url: `https://github.com/${repo}/pull/7`, head_sha: "e".repeat(40), ...(evidence ? { evidence } : {}) };
    await pg.db.transaction((tx) => insertEvents(tx, attemptStream(c.job, c.attempt), [{ type: prOpened, source: "test", payload, idempotencyKey: `pr-opened:${c.turn}` }]));
    return c.job;
  }

  test("a blob answers with its job's repo and recorded sha256 only for the job whose pr.opened recorded it", async () => {
    const mine = "a".repeat(40);
    const theirs = "b".repeat(40);
    const job = await jobWithPr(web, mine);
    const other = await jobWithPr(api, theirs);
    const old = await jobWithPr(web, null);
    expect(await recordedScreenshot(pg.db, job, mine)).toEqual({ repo: web, sha256: mine.slice(0, 32).repeat(2) });
    expect(await recordedScreenshot(pg.db, other, theirs)).toEqual({ repo: api, sha256: theirs.slice(0, 32).repeat(2) });
    expect(await recordedScreenshot(pg.db, job, theirs), "another job's blob").toBeNull();
    expect(await recordedScreenshot(pg.db, old, mine), "a pr.opened without evidence").toBeNull();
  });
});
