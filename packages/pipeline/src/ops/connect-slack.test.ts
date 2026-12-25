import { actorOf, ItemKey, JobId, SLACK_SYNC } from "@factory/core";
import { createDatabase, type Database, saveSourceConnection, schema, sealingKeysFrom, slackDeliveryHealth, sourceConfig, updateSourceConfig } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, FakeSlack, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { connectSlack } from "./connect-slack";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "w".repeat(32) });
const LAST = { runId: "run-1", last: true };
const RETRYING = { runId: "run-1", last: false };

describeDb("connectSlack", () => {
  let database: TestDatabase;
  let pg: Database;
  const slack = new FakeSlack();

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const save = (botToken: string) =>
    saveSourceConnection(
      pg.db,
      keys,
      "slack",
      {
        config: { teamId: null, teamName: null, botUserId: null, oauthClientId: null, notify: { kind: "owner_dm" } },
        inbound: { signingSecret: slack.signingSecret, oauthClientSecret: null },
        outbound: { botToken },
        state: "connecting",
      },
      actorOf("owner1"),
    );
  const deps = () => ({ db: pg.db, keys, fetch: slack.fetch });

  test("stores the workspace and bot user the token belongs to, and connects; a retry converges", async () => {
    const { updatedAt } = await save(slack.botToken);
    const input = { savedAt: updatedAt.toISOString() };
    expect(await connectSlack(deps(), input, RETRYING)).toEqual({ kind: "connected", teamId: slack.team.id });
    expect(await connectSlack(deps(), input, RETRYING)).toEqual({ kind: "connected", teamId: slack.team.id });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({
      state: "connected",
      config: { teamId: slack.team.id, teamName: slack.team.name, botUserId: slack.botUserId, oauthClientId: null, notify: { kind: "owner_dm" } },
    });
  });

  test("notifications start from the first connect, which a reconnect keeps; a reconnect retries stuck messages", async () => {
    const { updatedAt } = await save(slack.botToken);
    const first = new Date("2026-12-08T10:00:00Z");
    await connectSlack({ ...deps(), clock: () => first }, { savedAt: updatedAt.toISOString() }, RETRYING);
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyFrom).toBe(first.toISOString());
    const now = new Date();
    await pg.db.insert(schema.slackMessages).values({
      id: "stuck",
      itemKey: ItemKey.parse("question:dashboard:a#1:q"),
      job: JobId.parse("dashboard:a"),
      kind: "question",
      channel: "D1",
      state: "open",
      ts: "1.1",
      fingerprint: "f",
      firstClaimedAt: now,
      claimedAt: now,
      claimedBy: "run",
      failures: SLACK_SYNC.maxFailures,
      lastError: "Slack chat.update failed: fatal_error",
      updatedAt: now,
    });
    expect((await slackDeliveryHealth(pg.db)).stuck).toBe(1);
    await connectSlack({ ...deps(), clock: () => new Date("2026-12-09T10:00:00Z") }, { savedAt: updatedAt.toISOString() }, RETRYING);
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyFrom).toBe(first.toISOString());
    expect(await slackDeliveryHealth(pg.db)).toEqual({ stuck: 0, lastError: null });
    await pg.db.delete(schema.slackMessages);
  });

  test("a token Slack refuses fails the connection with a reason the owner can act on", async () => {
    const { updatedAt } = await save("xoxb-not-the-right-token");
    expect(await connectSlack(deps(), { savedAt: updatedAt.toISOString() }, RETRYING)).toEqual({ kind: "failed", reason: expect.stringContaining("refused the bot token") });
    expect((await sourceConfig(pg.db, "slack"))?.state).toBe("failed");
  });

  test("a Slack outage or a short rate limit throws so the task retries, and leaves the connection connecting", async () => {
    const { updatedAt } = await save(slack.botToken);
    for (const failure of ["fatal_error", "ratelimited", "request_timeout"]) {
      slack.fail("auth.test", failure);
      await expect(connectSlack(deps(), { savedAt: updatedAt.toISOString() }, RETRYING)).rejects.toThrow(failure);
      expect((await sourceConfig(pg.db, "slack"))?.state).toBe("connecting");
    }
    slack.fail("auth.test", null);
    const outage = { ...deps(), fetch: async () => new Response("bad gateway", { status: 502 }) };
    await expect(connectSlack(outage, { savedAt: updatedAt.toISOString() }, RETRYING)).rejects.toThrow("http_502");
    expect((await sourceConfig(pg.db, "slack"))?.state).toBe("connecting");
  });

  test("a Slack outage on the last attempt fails the connection and asks the owner to save and check again", async () => {
    const { updatedAt } = await save(slack.botToken);
    slack.fail("auth.test", "fatal_error");
    const result = await connectSlack(deps(), { savedAt: updatedAt.toISOString() }, LAST).catch((error: unknown) => error);
    slack.fail("auth.test", null);
    expect(result).toEqual({ kind: "failed", reason: expect.stringContaining("Save and check again") });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({ state: "failed", detail: expect.stringContaining("fatal_error") });
  });

  test("a last retry after an earlier attempt connected this save does not ask Slack again, so an outage cannot fail it", async () => {
    const { updatedAt } = await save(slack.botToken);
    const input = { savedAt: updatedAt.toISOString() };
    expect(await connectSlack(deps(), input, RETRYING)).toEqual({ kind: "connected", teamId: slack.team.id });
    slack.fail("auth.test", "fatal_error");
    const retry = await connectSlack(deps(), input, LAST).catch((error: unknown) => error);
    slack.fail("auth.test", null);
    expect(retry).toEqual({ kind: "connected", teamId: slack.team.id });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({ state: "connected", detail: null });
  });

  test("a rate-limited run for an older save of the same token leaves the newer save alone", async () => {
    const { updatedAt: older } = await save(slack.botToken);
    slack.rateLimit("auth.test", 600);
    const resaving = { ...deps(), fetch: async (url: URL, init: RequestInit) => {
      await save(slack.botToken);
      return slack.fetch(url, init);
    } };
    expect(await connectSlack(resaving, { savedAt: older.toISOString() }, RETRYING)).toEqual({ kind: "superseded" });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({ state: "connecting", detail: null });
  });

  test("a rate limit longer than the check waits fails the connection with a reason that says to check again later", async () => {
    const { updatedAt } = await save(slack.botToken);
    slack.rateLimit("auth.test", 600);
    expect(await connectSlack(deps(), { savedAt: updatedAt.toISOString() }, RETRYING)).toEqual({ kind: "failed", reason: expect.stringContaining("rate-limited") });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({ state: "failed", detail: expect.stringContaining("press Save on /setup/slack") });
  });

  test("a run for an older save, or a retry after the owner changed the destination, checks the token saved now", async () => {
    const { updatedAt: older } = await save("xoxb-not-the-right-token");
    await save(slack.botToken);
    await updateSourceConfig(pg.db, "slack", { notify: { kind: "channel", id: "C0FACTORY" } });
    expect(await connectSlack(deps(), { savedAt: older.toISOString() }, RETRYING)).toEqual({ kind: "connected", teamId: slack.team.id });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({ state: "connected", config: { notify: { kind: "channel", id: "C0FACTORY" } } });
  });

  test("a token replaced while Slack was being asked is left for the run of the new save", async () => {
    await save(slack.botToken);
    const replacing = { ...deps(), fetch: async (url: URL, init: RequestInit) => {
      await save("xoxb-the-newer-token-000");
      return slack.fetch(url, init);
    } };
    expect(await connectSlack(replacing, { savedAt: new Date().toISOString() }, RETRYING)).toEqual({ kind: "superseded" });
    expect((await sourceConfig(pg.db, "slack"))?.state).toBe("connecting");
  });
});
