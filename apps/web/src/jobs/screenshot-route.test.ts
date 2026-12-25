import { type JobId, principalOf, RepoFullName, SCREENSHOT_REF_PREFIX } from "@factory/core";
import { claimJob, createDatabase, type Database, insertEvents, recordedScreenshot, seedRepo } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { prOpened } from "@factory/events";
import { blobSha, type Fetch, prReader } from "@factory/github";
import { describeDb, FakeGitHub, pngWithIdat, freshDatabase, NO_LIMIT, pngChunk, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { createHash, randomUUID } from "node:crypto";
import { screenshotResponse, type ScreenshotRouteDeps } from "./screenshot-route";

const repo = RepoFullName.parse("acme/web");
const OWNER = principalOf({ id: "owner1", email: "octocat@example.test" }, "owner");
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describeDb("the screenshot route", () => {
  let database: TestDatabase;
  let pg: Database;
  const github = new FakeGitHub();
  const blobReads: string[] = [];
  const fetchFn: Fetch = (input, init) => {
    if (String(input).includes("/git/blobs/")) blobReads.push(String(input));
    return github.fetch(input, init);
  };

  const mine = pngWithIdat();
  const theirs = pngWithIdat([0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
  const swapped = pngWithIdat(undefined, pngChunk("tEXt", Buffer.from("x")));
  const notPng = Buffer.from("<svg onload=alert(1)>");
  let job: JobId;

  async function jobWithShot(bytes: Buffer, recordedSha256 = sha256(bytes)) {
    const c = started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Restyle the header", repo, claimedBy: "owner" }, NO_LIMIT));
    const commit = "c".repeat(40);
    const evidence = {
      ref: `${SCREENSHOT_REF_PREFIX}${c.turn}/${commit}`,
      commit_sha: commit,
      shots: [{ file: "home.png", caption: "The home page", blob_sha: blobSha(bytes), sha256: recordedSha256, bytes: bytes.length, width: 1, height: 1 }],
      rejected: [],
    };
    const payload = { turn_id: c.turn, number: 7, url: `https://github.com/${repo}/pull/7`, head_sha: "e".repeat(40), evidence };
    await pg.db.transaction((tx) => insertEvents(tx, `attempt:${c.job}#${c.attempt}`, [{ type: prOpened, source: "test", payload, idempotencyKey: `pr-opened:${c.turn}` }]));
    return c.job;
  }

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, repo);
    github.seedRepo(repo, { "README.md": "hello\n" }, 77);
    for (const bytes of [mine, theirs, swapped, notPng]) github.blobs.set(blobSha(bytes), bytes);
    job = await jobWithShot(mine);
    await jobWithShot(theirs);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const deps = (over: Partial<ScreenshotRouteDeps> = {}): ScreenshotRouteDeps => ({
    principal: async () => OWNER,
    recorded: (j, blob) => recordedScreenshot(pg.db, j, blob),
    blob: (r, sha, max) => prReader({ appId: github.appId, privateKey: github.privateKey }, fetchFn).blob(r, sha, max),
    log: () => {},
    ...over,
  });
  const get = (forJob: JobId, blob: string, d = deps(), headers: HeadersInit = {}) =>
    screenshotResponse(new Request(`http://factory.test/api/jobs/${encodeURIComponent(forJob)}/screenshots/${blob}`, { headers }), { id: encodeURIComponent(forJob), blob }, d);

  test("a recorded screenshot answers 200 with the PNG bytes and headers that keep it an inert, cached image", async () => {
    const res = await get(job, blobSha(mine));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toEqual({
      "cache-control": "private, max-age=31536000, immutable",
      "content-disposition": "inline",
      "content-length": String(mine.length),
      "content-security-policy": "default-src 'none'; sandbox",
      "content-type": "image/png",
      etag: `"${blobSha(mine)}"`,
      "x-content-type-options": "nosniff",
    });
    expect(Buffer.from(await res.arrayBuffer()).equals(mine)).toBe(true);
  });

  test("a matching If-None-Match answers 304 without reading GitHub", async () => {
    blobReads.length = 0;
    const res = await get(job, blobSha(mine), deps(), { "If-None-Match": `W/"${blobSha(mine)}"` });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe(`"${blobSha(mine)}"`);
    expect(blobReads).toEqual([]);
  });

  test("no session is 401 before any read", async () => {
    blobReads.length = 0;
    let looked = false;
    const res = await get(job, blobSha(mine), deps({ principal: async () => null, recorded: async () => ((looked = true), null) }));
    expect(res.status).toBe(401);
    expect([looked, blobReads]).toEqual([false, []]);
  });

  test("a blob GitHub holds for another job is 404 for this one, and a malformed sha is 400", async () => {
    blobReads.length = 0;
    expect((await get(job, blobSha(theirs))).status).toBe(404);
    expect(blobReads, "the lookup refused before GitHub").toEqual([]);
    expect((await get(job, "A".repeat(40))).status).toBe(400);
    expect((await get(job, "../../etc")).status).toBe(400);
  });

  test("bytes that do not hash to the recorded sha256 are 502, and a blob gone from GitHub is 404", async () => {
    const forged = await jobWithShot(swapped, sha256(mine));
    expect((await get(forged, blobSha(swapped))).status).toBe(502);
    github.blobs.delete(blobSha(mine));
    expect((await get(job, blobSha(mine))).status).toBe(404);
    github.blobs.set(blobSha(mine), mine);
  });

  test("bytes that match the recorded sha256 but do not parse as a PNG are 502", async () => {
    const recordedAsShot = await jobWithShot(notPng);
    expect((await get(recordedAsShot, blobSha(notPng))).status).toBe(502);
  });
});
