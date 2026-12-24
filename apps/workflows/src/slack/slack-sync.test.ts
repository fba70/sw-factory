import { actorOf, type JobId, QuestionId, RepoFullName, SLACK_SYNC, type TurnId } from "@factory/core";
import {
  claimJob,
  claimSlackMessage,
  createDatabase,
  type Database,
  linkIdentity,
  ownerPrincipal,
  pressSlackMessage,
  recordIntent,
  saveSourceConnection,
  schema,
  sealingKeysFrom,
  seedRepo,
  slackDeliveryHealth,
  slackMessageById,
  slackMessageRows,
  sourceConfig,
  updateSourceConfig,
} from "@factory/db";

import { migrate } from "@factory/db/migrate";
import { NO_LONGER_NEEDED, NOTICE_EVENT, slackRowId } from "@factory/sources";
import { describeDb, FakeSlack, freshDatabase, linkRequestId, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, test } from "@factory/testing/test";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { type SlackSyncDeps, slackPlan, slackSync } from "./slack-sync";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "n".repeat(32) });
const REPO = RepoFullName.parse("acme/web");
const BASE = "https://factory.example";
const LEASE = SLACK_SYNC.leaseMs;

describeDb("slackSync", () => {
  let database: TestDatabase;
  let pg: Database;
  let slack: FakeSlack;
  let clock: Date;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, REPO);
    await pg.db.insert(schema.users).values({ id: "owner1", name: "Octo Cat", email: "octocat@example.test", githubLogin: "octocat" });
    await pg.db.insert(schema.accounts).values({ id: "acc-owner", userId: "owner1", providerId: "github", accountId: "583231" });
    await pg.db.insert(schema.ownerBinding).values({ githubId: "583231", githubLogin: "octocat" });
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });
  beforeEach(async () => {
    slack = new FakeSlack();
    clock = new Date();
    await pg.db.delete(schema.slackMessages);
    await pg.db.update(schema.jobs).set({ stage: "implementing", question: null });
    await saveSourceConnection(
      pg.db,
      keys,
      "slack",
      {
        config: { teamId: slack.team.id, teamName: slack.team.name, botUserId: slack.botUserId, oauthClientId: null, notify: { kind: "owner_dm" }, notifyFrom: new Date(clock.getTime() - 3_600_000).toISOString() },
        inbound: { signingSecret: slack.signingSecret, oauthClientSecret: null },
        outbound: { botToken: slack.botToken },
        state: "connected",
      },
      actorOf("owner1"),
    );
    await linkIdentity(pg.db, "owner1", { provider: "slack", externalId: "U0OWNER", workspaceId: slack.team.id, displayName: "Octo Cat" }, linkRequestId());
  });

  const deps = (over: Partial<SlackSyncDeps> = {}): SlackSyncDeps => ({ db: pg.db, keys, baseUrl: BASE, clock: () => clock, runId: randomUUID(), fetch: slack.fetch, log: () => {}, ...over });
  const sync = (over: Partial<SlackSyncDeps> = {}) => slackSync(deps(over), { at: clock.toISOString() });
  const later = (ms: number) => (clock = new Date(clock.getTime() + ms));

  async function ask(text: string, options: string[] = ["Yes", "No"]): Promise<{ job: JobId; turn: TurnId }> {
    const claimed = started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: `Fix ${text}`, repo: REPO, claimedBy: "user:owner1" }, NO_LIMIT));
    await setQuestion(claimed.job, claimed.turn, text, options);
    return claimed;
  }
  const setQuestion = (job: JobId, turn: TurnId, text: string, options: string[], stageAt = clock) =>
    pg.db
      .update(schema.jobs)
      .set({ stage: "waiting", stageAt, question: { id: QuestionId.parse(`q:${turn}:1`), source: "agent", text, options, turn, asked_at: stageAt.toISOString() } })
      .where(eq(schema.jobs.id, job));
  const moveOn = (job: JobId) => pg.db.update(schema.jobs).set({ stage: "implementing", question: null }).where(eq(schema.jobs.id, job));
  const answer = async (job: JobId, turn: TurnId) => {
    expect(await recordIntent(pg.db, (await ownerPrincipal(pg.db))!, job, { kind: "answer", questionId: QuestionId.parse(`q:${turn}:1`), option: 0, text: "", requestId: randomUUID() })).toMatchObject({ ok: true });
    await moveOn(job);
  };
  const rows = () => slackMessageRows(pg.db, []);
  const allRows = () => pg.db.select().from(schema.slackMessages);
  const shownText = (post: { channel: string; ts: string }) => JSON.stringify(slack.shown(post.channel, post.ts)?.blocks);
  const toChannel = (id: string) => updateSourceConfig(pg.db, "slack", { notify: { kind: "channel", id }, notifyProblem: null });

  async function crashedPost(job: JobId, channel: string): Promise<string> {
    const notice = (await slackPlan(pg.db, clock)).notices.find((n) => n.item.card.id === job)!;
    const id = slackRowId(notice.key);
    expect((await claimSlackMessage(pg.db, { id, itemKey: notice.key, kind: notice.kind, job, channel, fingerprint: notice.fingerprint }, "dead-run", clock, LEASE)).kind).toBe("fresh");
    slack.postAsOther(channel, { event_type: NOTICE_EVENT, event_payload: { row: id } }, "lost");
    return id;
  }

  test("a question is posted once to the owner's DM, with the marker metadata, and a second run changes nothing", async () => {
    await ask("the login bug");
    expect(await sync()).toMatchObject({ kind: "synced", done: 1, failed: 0 });
    expect(slack.posts).toHaveLength(1);
    const [post] = slack.posts;
    expect(post).toMatchObject({ channel: "D0OWNER", metadata: { event_type: NOTICE_EVENT } });
    expect(post?.text).toContain("Fix the login bug");
    expect(JSON.stringify(post?.blocks)).toContain("1. Yes");
    expect(await rows()).toMatchObject([{ state: "open", ts: post?.ts, channel: "D0OWNER" }]);
    expect(await sync()).toMatchObject({ done: 0 });
    expect(slack.posts).toHaveLength(1);
    expect((await slackPlan(pg.db, clock)).ops).toEqual([]);
  });

  test("a changed question edits the message in place, and an answered one reads Answered", async () => {
    const { job, turn } = await ask("the cache");
    await sync();
    await setQuestion(job, turn, "Which cache layer?", ["Redis", "Memory"]);
    await sync();
    const [post] = slack.posts;
    expect(slack.posts).toHaveLength(1);
    expect(shownText(post!)).toContain("Which cache layer?");
    await answer(job, turn);
    await sync();
    expect(slack.posts).toHaveLength(1);
    expect(shownText(post!)).toContain("✅ Answered");
    expect(await rows()).toEqual([]);
    expect(await allRows()).toMatchObject([{ state: "resolved", resolution: "✅ Answered" }]);
  });

  test("a question that left the inbox without an answer does not claim it was answered", async () => {
    const { job } = await ask("the stop");
    await sync();
    await moveOn(job);
    await sync();
    expect(shownText(slack.posts[0]!)).toContain(NO_LONGER_NEEDED);
    expect(shownText(slack.posts[0]!)).not.toContain("Answered");
  });

  test("a run that crashed after chat.postMessage, before it stored the ts, is adopted by the next run: no second message", async () => {
    const { job } = await ask("the crash");
    await crashedPost(job, "D0OWNER");
    expect(await sync(), "inside the lease the dead run's row is left alone").toMatchObject({ done: 0 });
    later(LEASE + 1_000);
    expect(await sync()).toMatchObject({ done: 1 });
    expect(slack.posts).toHaveLength(1);
    expect(await rows()).toMatchObject([{ state: "open", ts: slack.posts[0]?.ts }]);
    expect(shownText(slack.posts[0]!), "the adopted message is brought up to date").toContain("Fix the crash");
  });

  test("two runs that died one after the other still leave one message: recovery searches from the first claim, not the last", async () => {
    const { job } = await ask("the double crash");
    const id = await crashedPost(job, "D0OWNER");
    later(LEASE + 1_000);
    const notice = (await slackPlan(pg.db, clock)).notices.find((n) => n.item.card.id === job)!;
    expect((await claimSlackMessage(pg.db, { id, itemKey: notice.key, kind: notice.kind, job, channel: "D0OWNER", fingerprint: notice.fingerprint }, "second-dead-run", clock, LEASE)).kind).toBe("reclaimed");
    later(LEASE + 1_000);
    expect(await sync()).toMatchObject({ done: 1 });
    expect(slack.posts, "the first run's message is adopted").toHaveLength(1);
  });

  test("two runs reclaiming one stale row at once post nothing new", async () => {
    const { job } = await ask("the stale race");
    await crashedPost(job, "D0OWNER");
    later(LEASE + 1_000);
    const results = await Promise.all([sync(), sync(), sync()]);
    expect(results.map((r) => (r.kind === "synced" ? r.done : -1)).sort()).toEqual([0, 0, 1]);
    expect(slack.posts).toHaveLength(1);
  });

  test("recovery reads past the first page of history", async () => {
    const { job } = await ask("the busy channel");
    await crashedPost(job, "D0OWNER");
    for (let i = 0; i < 250; i++) slack.postAsOther("D0OWNER");
    later(LEASE + 1_000);
    await sync();
    expect(slack.posts.filter((p) => p.metadata?.event_type === NOTICE_EVENT)).toHaveLength(1);
    expect((await rows())[0]?.ts).toBe(slack.posts[0]?.ts);
  });

  test("a reclaimed row that already has a message updates it in place without reading history", async () => {
    await ask("the old message");
    await sync();
    await pg.db.update(schema.slackMessages).set({ state: "posting", claimedBy: "dead-run", claimedAt: clock });
    later(LEASE + 1_000);
    slack.calls.length = 0;
    expect(await sync()).toMatchObject({ done: 1 });
    expect(slack.calls).not.toContain("conversations.history");
    expect(slack.posts).toHaveLength(1);
    expect(await rows()).toMatchObject([{ state: "open", ts: slack.posts[0]?.ts }]);
  });

  test("recovery reads a bounded number of history pages, then posts again", async () => {
    const { job } = await ask("the endless channel");
    await crashedPost(job, "D0OWNER");
    for (let i = 0; i < 1_200; i++) slack.postAsOther("D0OWNER");
    later(LEASE + 1_000);
    slack.calls.length = 0;
    expect(await sync()).toMatchObject({ done: 1 });
    expect(slack.calls.filter((method) => method === "conversations.history")).toHaveLength(5);
  });

  test("two syncs at once post one message", async () => {
    await ask("the race");
    await Promise.all([sync(), sync(), sync()]);
    expect(slack.posts).toHaveLength(1);
  });

  test("a run that lost its row to another run deletes the message it posted, so the item keeps one", async () => {
    await ask("the lost race");
    const racing: SlackSyncDeps["fetch"] = async (url, init) => {
      const response = await slack.fetch(url, init);
      if (String(url).endsWith("chat.postMessage")) await pg.db.update(schema.slackMessages).set({ claimedBy: "faster-run", state: "open", ts: "1700000000.000001" });
      return response;
    };
    expect(await sync({ fetch: racing })).toMatchObject({ done: 0, skipped: 1 });
    expect(slack.deleted).toHaveLength(1);
    expect(await rows()).toMatchObject([{ state: "open", ts: "1700000000.000001" }]);
  });

  test("a resolve that lands while an edit is still in Slack wins: the late edit puts the resolution back", async () => {
    const { job, turn } = await ask("the overlap");
    await sync();
    const [post] = slack.posts;
    await setQuestion(job, turn, "A newer question?", ["Yes", "No"]);
    let resolvedMeanwhile = false;
    const slowEdit: SlackSyncDeps["fetch"] = async (url, init) => {
      if (String(url).endsWith("chat.update") && !resolvedMeanwhile) {
        resolvedMeanwhile = true;
        await moveOn(job);
        expect(await sync()).toMatchObject({ done: 1 });
      }
      return slack.fetch(url, init);
    };
    await sync({ fetch: slowEdit });
    expect(shownText(post!)).toContain(NO_LONGER_NEEDED);
    expect(shownText(post!)).not.toContain("A newer question?");
    expect(await allRows()).toMatchObject([{ state: "resolved" }]);
  });

  test("an owner's DM Slack will not open counts as a failure each run, and stops notifications with a reason once it keeps failing", async () => {
    await ask("the closed DM");
    slack.fail("conversations.open", "user_disabled");
    for (let i = 0; i < SLACK_SYNC.maxFailures; i++) expect(await sync()).toMatchObject({ kind: "synced", failed: 1 });
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyProblem).toContain("user_disabled");
    expect(await sync()).toMatchObject({ kind: "blocked", why: expect.stringContaining("owner's DM") });
    expect((await slackPlan(pg.db, clock)).ops).toEqual([]);
  });

  test("a DM failure that lands after the owner saved a channel neither counts on nor blocks the new destination", async () => {
    await ask("the DM left behind");
    await updateSourceConfig(pg.db, "slack", { notifyFailures: SLACK_SYNC.maxFailures - 1 });
    slack.fail("conversations.open", "user_disabled");
    const savedMeanwhile: SlackSyncDeps["fetch"] = async (url, init) => {
      if (String(url).endsWith("conversations.open")) await toChannel("C0NEW");
      return slack.fetch(url, init);
    };
    expect(await sync({ fetch: savedMeanwhile })).toMatchObject({ failed: 1, stopped: null });
    expect((await sourceConfig(pg.db, "slack"))?.config).toMatchObject({ notify: { kind: "channel", id: "C0NEW" }, notifyProblem: null, notifyFailures: SLACK_SYNC.maxFailures - 1 });
  });

  test("an app without channels:join that cannot update its message in a public channel asks for a reinstall; one that can join joins and updates", async () => {
    await toChannel("C0OLDAPP");
    slack.fail("conversations.join", "missing_scope");
    const old = await ask("the old manifest edit");
    await sync();
    await setQuestion(old.job, old.turn, "Edited without membership?", []);
    expect(await sync()).toMatchObject({ stopped: "destination" });
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyProblem).toContain("reinstall the app from the current manifest to add channels:join");

    slack.fail("conversations.join", null);
    await toChannel("C0LEFT");
    const left = await ask("the channel the app left");
    await sync();
    slack.joined.delete("C0LEFT");
    await setQuestion(left.job, left.turn, "Edited after a kick?", []);
    expect(await sync()).toMatchObject({ failed: 0, stopped: null });
    expect(slack.joined.has("C0LEFT")).toBe(true);
    expect(shownText(slack.posts.find((p) => p.channel === "C0LEFT")!)).toContain("Edited after a kick?");
  });

  test("a Slack outage fails the message, not the run; the next run after the lease posts it", async () => {
    await ask("the outage");
    slack.fail("chat.postMessage", "fatal_error");
    expect(await sync()).toMatchObject({ kind: "synced", done: 0, failed: 1 });
    expect(await rows()).toMatchObject([{ failures: 1 }]);
    slack.fail("chat.postMessage", null);
    later(LEASE + 1_000);
    expect(await sync()).toMatchObject({ done: 1, failed: 0 });
    expect(slack.posts).toHaveLength(1);
    expect(await rows()).toMatchObject([{ failures: 0, state: "open" }]);
  });

  test("a message that keeps failing stops being tried, and /setup/slack can show it as stuck with its error", async () => {
    const { job, turn } = await ask("the stuck edit");
    await sync();
    slack.fail("chat.update", "fatal_error");
    for (let i = 0; i < SLACK_SYNC.maxFailures; i++) {
      await setQuestion(job, turn, `Edit ${i}`, []);
      expect(await sync()).toMatchObject({ failed: 1 });
    }
    expect((await slackPlan(pg.db, clock)).ops, "nothing left that can progress, so reconcile starts nothing").toEqual([]);
    expect(await slackDeliveryHealth(pg.db)).toEqual({ stuck: 1, lastError: { error: "Slack chat.update failed: fatal_error", at: expect.any(Date) } });
  });

  test("a revoked token fails the connection with the reason, and nothing syncs until a new one is saved", async () => {
    await ask("the revoked token");
    slack.fail("conversations.open", "token_revoked");
    expect(await sync()).toMatchObject({ stopped: "token", failed: 0 });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({ state: "failed", detail: expect.stringContaining("revoked") });
    expect((await slackPlan(pg.db, clock)).ops).toEqual([]);
  });

  test("a token refused after the owner saved a new one leaves the new connection alone", async () => {
    await ask("the replaced token");
    slack.fail("conversations.open", "token_revoked");
    const savingMidRun: SlackSyncDeps["fetch"] = async (url, init) => {
      const { config } = (await sourceConfig(pg.db, "slack"))!;
      await saveSourceConnection(pg.db, keys, "slack", { config, inbound: { signingSecret: slack.signingSecret, oauthClientSecret: null }, outbound: { botToken: "xoxb-fake-bot-token-0002" }, state: "connected" }, actorOf("owner1"));
      return slack.fetch(url, init);
    };
    expect(await sync({ fetch: savingMidRun })).toMatchObject({ stopped: "token" });
    expect(await sourceConfig(pg.db, "slack")).toMatchObject({ state: "connected" });
  });

  test("a press's pending line gives way to the controls when the item changes", async () => {
    const { job, turn } = await ask("the pressed question");
    await sync();
    const [row] = await rows();
    expect(await pressSlackMessage(pg.db, row!.id, clock)).toBe(true);
    await setQuestion(job, turn, "A reworded question", ["Up", "Down"]);
    expect(await sync()).toMatchObject({ done: 1 });
    expect(shownText(slack.posts[0]!)).toContain("A reworded question");
    expect(shownText(slack.posts[0]!), "the changed question can be answered again").toContain("inbox:answer:0");
    expect(await slackMessageById(pg.db, row!.id)).toMatchObject({ pendingAt: null });
  });

  test("a press whose item is still open after a few minutes gets its controls back, as after a change request or a refused retry", async () => {
    await ask("the press that changed nothing");
    await sync();
    const [row] = await rows();
    expect(await pressSlackMessage(pg.db, row!.id, clock)).toBe(true);
    later(SLACK_SYNC.pendingMs - 1_000);
    expect((await slackPlan(pg.db, clock)).ops, "inside the wait the pending line stays").toEqual([]);
    later(2_000);
    expect(await sync()).toMatchObject({ done: 1 });
    expect(shownText(slack.posts[0]!)).toContain("inbox:answer:0");
    expect(await slackMessageById(pg.db, row!.id)).toMatchObject({ pendingAt: null });
    expect((await slackPlan(pg.db, clock)).ops).toEqual([]);
  });

  test("a press that lands while a sync edits the message keeps its pending line", async () => {
    await ask("the press during an edit");
    await sync();
    const [row] = await rows();
    expect(await pressSlackMessage(pg.db, row!.id, clock)).toBe(true);
    later(SLACK_SYNC.pendingMs + 1_000);
    const pressedAgain = new Date(clock.getTime());
    const pressDuringEdit: SlackSyncDeps["fetch"] = async (url, init) => {
      if (String(url).endsWith("chat.update")) expect(await pressSlackMessage(pg.db, row!.id, pressedAgain)).toBe(true);
      return slack.fetch(url, init);
    };
    await sync({ fetch: pressDuringEdit });
    expect(await slackMessageById(pg.db, row!.id)).toMatchObject({ pendingAt: pressedAgain });
  });

  test("a message someone deleted is posted again when it changes", async () => {
    const { job, turn } = await ask("the deleted message");
    await sync();
    slack.posts.length = 0;
    await setQuestion(job, turn, "Still there?", []);
    expect(await sync()).toMatchObject({ done: 1, failed: 0 });
    expect(slack.posts).toHaveLength(1);
    expect(await rows()).toMatchObject([{ state: "open", ts: slack.posts[0]?.ts }]);
  });

  test("a resolved item that comes back to the inbox reopens its message, or posts it again when it is gone", async () => {
    const { job, turn } = await ask("the comeback");
    await sync();
    const [post] = slack.posts;
    await moveOn(job);
    await sync();
    await setQuestion(job, turn, "the comeback", ["Yes", "No"]);
    expect(await sync()).toMatchObject({ done: 1 });
    expect(slack.posts).toHaveLength(1);
    expect(shownText(post!)).toContain("1. Yes");
    expect(shownText(post!)).not.toContain(NO_LONGER_NEEDED);
    expect(await rows()).toMatchObject([{ state: "open", ts: post?.ts }]);

    await moveOn(job);
    await sync();
    slack.posts.length = 0;
    await setQuestion(job, turn, "the comeback", ["Yes", "No"]);
    expect(await sync()).toMatchObject({ done: 1 });
    expect(slack.posts).toHaveLength(1);
    expect(await rows()).toMatchObject([{ state: "open", ts: slack.posts[0]?.ts }]);
  });

  test("an item already waiting when notifications started is not posted; a newer one is", async () => {
    const old = await ask("the backlog");
    await setQuestion(old.job, old.turn, "the backlog", [], new Date(clock.getTime() - 2 * 3_600_000));
    await ask("the fresh one");
    await sync();
    expect(slack.posts.map((p) => p.text)).toEqual([expect.stringContaining("Fix the fresh one")]);
  });

  test("a connection saved before notifications existed starts notifying now, without the backlog", async () => {
    await pg.db.execute(sql`update source_connections set config = config - 'notifyFrom' where source = 'slack'`);
    const old = await ask("the old backlog");
    await setQuestion(old.job, old.turn, "the old backlog", [], new Date(clock.getTime() - 60_000));
    expect(await sync()).toMatchObject({ kind: "synced", done: 0 });
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyFrom).toBe(clock.toISOString());
    later(1_000);
    await ask("the first new one");
    expect(await sync()).toMatchObject({ done: 1 });
    expect(slack.posts.map((p) => p.text)).toEqual([expect.stringContaining("Fix the first new one")]);
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyFrom, "set once").toBe(new Date(clock.getTime() - 1_000).toISOString());
  });

  test("a public channel the app never joined is joined before its history is read, so a crashed post is recovered", async () => {
    await toChannel("C0PUBLIC");
    const { job } = await ask("the public channel");
    await crashedPost(job, "C0PUBLIC");
    later(LEASE + 1_000);
    expect(await sync()).toMatchObject({ done: 1, failed: 0 });
    expect(slack.joined.has("C0PUBLIC")).toBe(true);
    expect(slack.posts).toHaveLength(1);
  });

  test("an app installed without channels:join still posts to a public channel, recovers a crashed post as a new one, and asks for a reinstall when it cannot resolve one", async () => {
    await toChannel("C0OLDAPP");
    slack.fail("conversations.join", "missing_scope");
    await ask("the old manifest");
    expect(await sync(), "chat:write.public posts without joining").toMatchObject({ done: 1, failed: 0 });
    expect(slack.posts.map((p) => p.channel)).toEqual(["C0OLDAPP"]);

    const crashed = await ask("the old manifest crash");
    await crashedPost(crashed.job, "C0OLDAPP");
    later(LEASE + 1_000);
    expect(await sync(), "history needs membership, so the lost message is taken as never posted").toMatchObject({ done: 1, failed: 0 });
    expect(await rows()).toMatchObject([{ state: "open" }, { state: "open" }]);

    const gone = await ask("the old manifest resolve");
    await crashedPost(gone.job, "C0OLDAPP");
    await moveOn(gone.job);
    later(LEASE + 1_000);
    expect(await sync()).toMatchObject({ stopped: "destination" });
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyProblem).toContain("reinstall the app from the current manifest to add channels:join");
  });

  test("a private channel the app is not in stops notifications with a reason until the destination is saved again", async () => {
    slack.privateChannel("C0SECRET", false);
    await toChannel("C0SECRET");
    await ask("the private channel");
    expect(await sync()).toMatchObject({ stopped: "destination" });
    expect((await sourceConfig(pg.db, "slack"))?.config.notifyProblem).toContain("C0SECRET");
    expect(await sync()).toMatchObject({ kind: "blocked", why: expect.stringContaining("Invite the app") });
    expect((await slackPlan(pg.db, clock)).ops).toEqual([]);

    slack.privateChannel("C0SECRET", true);
    await toChannel("C0SECRET");
    later(LEASE + 1_000);
    expect(await sync(), "the refused claim is retried after its lease").toMatchObject({ done: 1 });
    expect(slack.posts.map((p) => p.channel)).toEqual(["C0SECRET"]);
  });

  test("the owner's DM needs the owner's Slack link in the connected workspace; until then nothing is planned or claimed", async () => {
    await pg.db.delete(schema.identityLinks);
    await linkIdentity(pg.db, "owner1", { provider: "slack", externalId: "U0ELSEWHERE", workspaceId: "T0OTHER", displayName: "Octo Cat" }, linkRequestId());
    await ask("the unlinked owner");
    expect(await sync()).toMatchObject({ kind: "blocked", why: expect.stringContaining("has not linked a Slack account") });
    expect((await slackPlan(pg.db, clock)).ops).toEqual([]);
    expect(await rows()).toEqual([]);
    expect(slack.calls).not.toContain("conversations.open");
  });

  test("an interrupted job stays off Slack, and nothing runs while Slack is not connected", async () => {
    const claimed = started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Idle", repo: REPO, claimedBy: "user:owner1" }, NO_LIMIT));
    await pg.db.update(schema.turns).set({ state: "done", outcome: "interrupted" }).where(eq(schema.turns.id, claimed.turn));
    const plan = await slackPlan(pg.db, clock);
    expect(plan.items.some((item) => item.card.id === claimed.job && item.kind === "idle"), "it is on the dashboard's inbox").toBe(true);
    expect(plan.notices.some((n) => n.item.card.id === claimed.job), "but not on Slack").toBe(false);
    await pg.db.update(schema.sourceConnections).set({ state: "failed" });
    expect(await sync()).toEqual({ kind: "not_connected" });
    expect((await slackPlan(pg.db, clock)).ops).toEqual([]);
  });
});
