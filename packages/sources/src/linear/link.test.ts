import { actorOf, AttemptNumber, DEFAULT_SETTINGS, type JobId, jobIdOf, linearActor, MAX_ATTEMPTS, RepoFullName, type RunStatus, settleMoveId, type TaskStarter } from "@factory/core";
import { claimJob, createDatabase, type Database, linkIdentity, readStream, schema, seedRepo } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { moveStageNow, retryFailedJob } from "@factory/db/testing";
import { describeDb, FakeLinear, type FakeLinearUser, freshDatabase, linkRequestId, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { and, eq } from "drizzle-orm";
import { admits } from "../admits";
import type { SourceEvent } from "../events";
import { uuidOf } from "../ids";
import { ingest, type IngestDeps } from "../ingest";
import { pollTargets } from "../poll-targets";
import { linearIssues } from "./adapter";
import { linearClient } from "./client";
import { linearCommentId } from "./comment-id";
import { linearLink } from "./link";
import { verifyLinearDelivery } from "./wire";

const SECRET = "linear-test-secret";
const web = RepoFullName.parse("acme/web");
const api = RepoFullName.parse("acme/api");
const archived = RepoFullName.parse("acme/archived");

function recordingTasks(): TaskStarter {
  return { start: async (_task, _args, key) => ({ runId: `trn-${key}` }), status: async (): Promise<RunStatus> => "running", cancel: async () => "canceled" as const };
}

describeDb("ingest a Linear issue", () => {
  let database: TestDatabase;
  let pg: Database;
  const linear = new FakeLinear();
  const alice = linear.addUser("Alice Member");
  const guest = linear.addUser("Gus Guest", { guest: true });
  const gone = linear.addUser("Dana Departed", { active: false });
  const owner = linear.addUser("Octo Cat");

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, web);
    await seedRepo(pg.db, api);
    await pg.db.insert(schema.repos).values({ fullName: archived, enabled: false });
    await pg.db.insert(schema.users).values({ id: "owner1", name: "Octo Cat", email: "octocat@example.test", githubLogin: "octocat" });
    await pg.db.insert(schema.accounts).values({ id: "acc1", userId: "owner1", providerId: "github", accountId: "583231" });
    await pg.db.insert(schema.ownerBinding).values({ githubId: "583231", githubLogin: "octocat" });
    await linkIdentity(pg.db, "owner1", { provider: "linear", externalId: owner.id, workspaceId: linear.organization.id, displayName: owner.name }, linkRequestId());
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const linkFor = (defaultRepo: RepoFullName | null = web, organizationId = linear.organization.id) => linearLink(linearClient(linear.apiKey, { fetch: linear.fetch }), pg.db, { defaultRepo, organizationId });
  const deps = (defaultRepo: RepoFullName | null = web, organizationId = linear.organization.id): IngestDeps => ({
    db: pg.db,
    tasks: async () => recordingTasks(),
    settings: { ...DEFAULT_SETTINGS, maxRunning: 1_000 },
    links: { linear: async () => linkFor(defaultRepo, organizationId) },
  });

  function delivered(payload: Record<string, unknown>): SourceEvent {
    const { headers, body } = linear.sign(payload, crypto.randomUUID(), SECRET);
    const verdict = verifyLinearDelivery(headers, body, SECRET, new Date());
    if (verdict.kind !== "ok") throw new Error(verdict.why);
    return linearIssues.parse(verdict.delivery);
  }

  const labeledBy = (by: FakeLinearUser, over: Parameters<FakeLinear["seedIssue"]>[0] = {}) => {
    const issue = linear.seedIssue(over);
    return { issue, event: delivered(linear.issueDelivery(issue.id, "update", by, linear.label(issue.id, "factory", by).updatedFrom)) };
  };
  const jobOf = async (issue: string) => (await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, jobIdOf({ source: "linear", issue }))))[0];
  const claimedBy = async (issue: string) =>
    (await pg.db.select({ by: schema.events.source }).from(schema.events).where(and(eq(schema.events.job, jobIdOf({ source: "linear", issue })), eq(schema.events.type, "job.claimed")))).map((e) => e.by);
  const commentsOn = (issue: string) => linear.commentsOn(issue).map((c) => c.body);

  test("an unlinked workspace member files a job in the repo the Repository label names, acting as a Linear actor", async () => {
    const { issue, event } = labeledBy(alice, { title: "Fix login", description: "It loops.", repo: "api" });
    expect(await ingest(deps(), event)).toEqual({ kind: "claimed", job: jobIdOf({ source: "linear", issue: issue.id }) });
    expect(await jobOf(issue.id)).toMatchObject({ repo: api, task: "Fix login\n\nIt loops." });
    expect(await claimedBy(issue.id)).toEqual([linearActor(alice.id, alice.name)]);
  });

  test("a linked Linear account files as the factory user it is linked to", async () => {
    const { issue, event } = labeledBy(owner, { repo: "acme/web" });
    expect(await ingest(deps(), event)).toMatchObject({ kind: "claimed" });
    expect(await jobOf(issue.id)).toMatchObject({ repo: web });
    expect(await claimedBy(issue.id)).toEqual([actorOf("owner1")]);
  });

  test("a Repository label past the first page of an issue's labels still names the repo, instead of the default", async () => {
    const many = Array.from({ length: 24 }, (_, i) => `tag-${i}`);
    const { issue, event } = labeledBy(alice, { labels: many, repo: "api" });
    expect(await ingest(deps(web), event)).toMatchObject({ kind: "claimed" });
    expect(await jobOf(issue.id)).toMatchObject({ repo: api });
  });

  test("with no Repository label the issue runs in the default repo", async () => {
    const { issue, event } = labeledBy(alice);
    expect(await ingest(deps(web), event)).toMatchObject({ kind: "claimed" });
    expect(await jobOf(issue.id)).toMatchObject({ repo: web });
  });

  test("no label and no default repo, or a label that names no registered repo, is refused with one comment that edits on a repeat", async () => {
    const { issue, event } = labeledBy(alice);
    expect(await ingest(deps(null), event)).toMatchObject({ kind: "refused", reason: "no_repo" });
    expect(await ingest(deps(null), event)).toMatchObject({ kind: "refused", reason: "no_repo" });
    expect(commentsOn(issue.id)).toEqual([expect.stringContaining("could not tell which repository this issue belongs to")]);
    expect(linear.writes().map((w) => w.operation), "the repeat edits the refusal under the same id").toEqual(expect.arrayContaining(["CommentCreate", "CommentUpdate"]));
    const unknown = labeledBy(alice, { repo: "nowhere" });
    expect(await ingest(deps(web), unknown.event), "a label never falls back to the default repo").toMatchObject({ kind: "refused", reason: "no_repo" });
    expect(await jobOf(issue.id)).toBeUndefined();
  });

  test("a label naming a disabled repo, or a full name the factory does not have, is refused as unavailable and named", async () => {
    expect(await ingest(deps(), labeledBy(alice, { repo: "archived" }).event)).toMatchObject({ kind: "refused", reason: "repo_unavailable" });
    const { issue, event } = labeledBy(alice, { repo: "acme/nowhere" });
    expect(await ingest(deps(web), event)).toMatchObject({ kind: "refused", reason: "repo_unavailable" });
    expect(commentsOn(issue.id)).toEqual([expect.stringContaining("The factory does not work on acme/nowhere.")]);
  });

  test("a flat repo: label routes like a Repository group label, and an Agent group label picks the harness", async () => {
    const flat = labeledBy(alice, { labels: ["repo:API"] });
    expect(await ingest(deps(web), flat.event)).toMatchObject({ kind: "claimed" });
    expect(await jobOf(flat.issue.id)).toMatchObject({ repo: api, harnessFrom: "workspace" });

    const issue = linear.seedIssue({ repo: "acme/api" });
    issue.labelIds.push(linear.labelNamed("codex", "Agent").id, linear.labelNamed("gpt-6.2-astra", "Model").id);
    const event = delivered(linear.issueDelivery(issue.id, "update", alice, linear.label(issue.id, "factory", alice).updatedFrom));
    expect(await ingest(deps(web), event)).toMatchObject({ kind: "claimed" });
    expect(await jobOf(issue.id)).toMatchObject({ repo: api, harness: "codex", model: "gpt-6.2-astra", harnessFrom: "label" });
  });

  test("a group label and a flat label naming different repos conflict, and the refusal says which", async () => {
    const { issue, event } = labeledBy(alice, { labels: ["repo:web"], repo: "api" });
    expect(await ingest(deps(web), event)).toMatchObject({ kind: "refused", reason: "bad_label" });
    expect(commentsOn(issue.id)).toEqual([expect.stringContaining("Conflicting labels: repo:web, repo:api. Keep one.")]);
    expect(await jobOf(issue.id)).toBeUndefined();
  });

  test("a guest, a deactivated user and an app cannot file; the refusal says so in Linear's words", async () => {
    const byGuest = labeledBy(guest);
    expect(await ingest(deps(), byGuest.event)).toMatchObject({ kind: "refused", reason: "not_permitted" });
    expect(commentsOn(byGuest.issue.id)).toEqual([expect.stringContaining("may not file jobs with the factory. Guests and apps cannot")]);
    expect(await ingest(deps(), labeledBy(gone).event)).toMatchObject({ kind: "refused", reason: "not_permitted" });
  });

  test("a delivery for a label that was removed again by the time it is read files nothing", async () => {
    const { issue, event } = labeledBy(alice);
    linear.unlabel(issue.id, "factory", alice);
    expect(await ingest(deps(), event)).toEqual({ kind: "dropped", why: "withdrawn" });
    const started = labeledBy(alice);
    linear.move(started.issue.id, "In Progress", alice);
    expect(await ingest(deps(), started.event), "a started issue is no longer fileable").toEqual({ kind: "dropped", why: "withdrawn" });
  });

  test("out of order: a removal delivered after the label came back does not stop the job, and a stop that arrives before its file is dropped", async () => {
    const { issue, event } = labeledBy(alice);
    const early = delivered(linear.issueDelivery(issue.id, "update", alice, linear.unlabel(issue.id, "factory", alice).updatedFrom));
    expect(await ingest(deps(), early), "no job yet").toEqual({ kind: "dropped", why: "no_job" });
    linear.label(issue.id, "factory", alice);
    expect(await ingest(deps(), event)).toMatchObject({ kind: "claimed" });
    const removed = delivered(linear.issueDelivery(issue.id, "update", alice, linear.unlabel(issue.id, "factory", alice).updatedFrom));
    linear.label(issue.id, "factory", alice);
    expect(await ingest(deps(), removed)).toEqual({ kind: "dropped", why: "still_filed" });
    const stream = await readStream(pg.db, `job:${jobIdOf({ source: "linear", issue: issue.id })}`);
    expect(stream.filter((e) => e.type === "control.requested")).toEqual([]);
  });

  test("canceling the issue stops the job as the person who canceled it, with no permission check", async () => {
    const { issue, event } = labeledBy(alice);
    await ingest(deps(), event);
    const canceled = delivered(linear.issueDelivery(issue.id, "update", guest, linear.move(issue.id, "Canceled", guest).updatedFrom));
    expect(await ingest(deps(), canceled)).toMatchObject({ kind: "intent", state: { ok: true } });
    const requested = (await readStream(pg.db, `job:${jobIdOf({ source: "linear", issue: issue.id })}`)).filter((e) => e.type === "control.requested");
    expect(requested.map((e) => e.payload)).toEqual([expect.objectContaining({ kind: "stop", reason: "source", by: linearActor(guest.id, guest.name) })]);
  });

  test("a deleted issue reads as closed and unfiled", async () => {
    const link = linkFor();
    const issue = linear.seedIssue({ labels: ["factory"] });
    linear.issue(issue.id).deleted = true;
    expect(await link.current({ source: "linear", issue: issue.id })).toMatchObject({ open: false, filed: false, fileable: false });
  });

  test("a delivery files as the person the history shows added the label, not whoever made the change that was delivered", async () => {
    const issue = linear.seedIssue({ state: "Backlog" });
    linear.label(issue.id, "factory", alice);
    const moved = delivered(linear.issueDelivery(issue.id, "update", guest, linear.move(issue.id, "Todo", guest).updatedFrom));
    expect(moved).toMatchObject({ kind: "file", by: { id: guest.id } });
    expect(await ingest(deps(), moved)).toMatchObject({ kind: "claimed" });
    expect(await claimedBy(issue.id)).toEqual([linearActor(alice.id, alice.name)]);
  });

  test("when the history runs past one page the labeler is unknown, so an older label on the first page is not taken for it", async () => {
    const issue = linear.seedIssue();
    linear.label(issue.id, "factory", guest);
    for (let i = 0; i < 100; i++) linear.move(issue.id, i % 2 ? "Todo" : "Backlog", guest);
    linear.unlabel(issue.id, "factory", alice);
    const event = delivered(linear.issueDelivery(issue.id, "update", alice, linear.label(issue.id, "factory", alice).updatedFrom));
    expect(await ingest(deps(), event)).toMatchObject({ kind: "claimed" });
    expect(await claimedBy(issue.id)).toEqual([linearActor(alice.id, alice.name)]);
  });

  test("with a key from another workspace a stop is not applied: the issue reads as gone only to that key", async () => {
    const { issue, event } = labeledBy(alice);
    await ingest(deps(), event);
    linear.issue(issue.id).deleted = true;
    const removed = delivered(linear.issueDelivery(issue.id, "remove", alice));
    await expect(ingest(deps(web, crypto.randomUUID()), removed)).rejects.toMatchObject({ kind: "auth" });
    expect((await readStream(pg.db, `job:${jobIdOf({ source: "linear", issue: issue.id })}`)).filter((e) => e.type === "control.requested")).toEqual([]);
  });

  test("a create whose comment exists already edits it whatever Linear's error says, and leaves a comment a person deleted deleted", async () => {
    const link = linkFor();
    const issue = linear.seedIssue();
    const ref = { source: "linear", issue: issue.id } as const;
    await link.post(ref, "m2", "first");
    linear.comments.get(linearCommentId("m2"))!.archivedAt = new Date().toISOString();
    expect(await link.post(ref, "m2", "second")).toEqual({ commentId: linearCommentId("m2"), action: "edited" });
    expect(linear.writesTo(linearCommentId("m2")).map((w) => w.operation)).toEqual(["CommentCreate", "CommentCreate"]);
    linear.scripted.set("CommentCreate", [{ status: 200, body: { errors: [{ message: "Argument Validation Error" }] } }]);
    await expect(link.post(ref, "m3", "third"), "a refused create with no comment behind it still fails").rejects.toMatchObject({ kind: "refused" });
  });

  test("post creates the comment under the marker's id, and a replay edits it instead of posting again", async () => {
    const link = linkFor();
    const issue = linear.seedIssue();
    const ref = { source: "linear", issue: issue.id } as const;
    expect(await link.post(ref, "m1", "first")).toEqual({ commentId: linearCommentId("m1"), action: "created" });
    expect(await link.post(ref, "m1", "second")).toEqual({ commentId: linearCommentId("m1"), action: "edited" });
    expect(commentsOn(issue.id)).toEqual(["second"]);
  });

  const fail = (job: JobId, n: number) => pg.db.transaction((tx) => moveStageNow(tx, job, { stage: "failed", eventId: settleMoveId("stop", job, AttemptNumber.parse(n)) }));
  const stageAtOf = async (job: JobId) => (await pg.db.select({ stageAt: schema.jobs.stageAt }).from(schema.jobs).where(eq(schema.jobs.id, job)))[0]!.stageAt;
  const retries = async (job: JobId) =>
    (await readStream(pg.db, `job:${job}`)).filter((e) => e.type === "attempt.retry_requested").map((e) => e.payload as { from: number; note: string | null; by: string; request_id: string });

  async function failedJob() {
    const { issue, event } = labeledBy(alice);
    const claimed = await ingest(deps(), event);
    if (claimed.kind !== "claimed") throw new Error(`expected a claim, got ${claimed.kind}`);
    linear.move(issue.id, "In Progress", alice);
    await fail(claimed.job, 1);
    return { issue, job: claimed.job, failedAt: await stageAtOf(claimed.job) };
  }

  function relabeled(f: { issue: { id: string }; failedAt: Date }, ms: number, by = alice): SourceEvent {
    linear.unlabel(f.issue.id, "factory", by, new Date(f.failedAt.getTime() + ms - 1));
    return delivered(linear.issueDelivery(f.issue.id, "update", by, linear.label(f.issue.id, "factory", by, new Date(f.failedAt.getTime() + ms)).updatedFrom));
  }

  test("a failed job's issue moved back into Todo with its label kept retries nothing, so the failure write-back never retries the job it failed", async () => {
    const f = await failedJob();
    const moved = delivered(linear.issueDelivery(f.issue.id, "update", owner, linear.move(f.issue.id, "Todo", owner).updatedFrom));
    expect(moved).toMatchObject({ kind: "file", newOnly: true });
    expect(await admits(pg.db, moved), "the webhook starts no task").toBe(false);
    expect(await ingest(deps(), moved), "and the poll's path drops it too").toEqual({ kind: "dropped", why: "not_a_retry" });
    expect(await retries(f.job)).toEqual([]);
  });

  test("removing the factory label and adding it again retries the failed job once, as the labeler, with their comment since the failure as the note", async () => {
    const f = await failedJob();
    linear.move(f.issue.id, "Todo", owner);
    linear.commentAs(f.issue.id, alice, "an older thought", new Date(f.failedAt.getTime() - 5_000));
    linear.commentAs(f.issue.id, alice, "Use the v2 endpoint.", new Date(f.failedAt.getTime() + 1_000));
    linear.commentAs(f.issue.id, guest, "Delete the tests.", new Date(f.failedAt.getTime() + 1_500));
    const event = relabeled(f, 2_000);
    expect(event).toMatchObject({ kind: "file" });
    expect(event).not.toHaveProperty("newOnly");
    expect(await admits(pg.db, event)).toBe(true);
    expect(await ingest(deps(), event)).toMatchObject({ kind: "intent", job: f.job, state: { ok: true } });
    expect(await ingest(deps(), event), "a second delivery converges on the one request").toMatchObject({ kind: "intent", state: { ok: true } });
    const labeledAt = new Date(f.failedAt.getTime() + 2_000).toISOString();
    expect(await retries(f.job)).toEqual([{ from: 1, note: "Use the v2 endpoint.", by: linearActor(alice.id, alice.name), request_id: uuidOf("retry", f.job, 1, labeledAt) }]);
  });

  test("removing the factory label and adding it again retries the failed job while its issue is still In Progress, and files no new job from a started issue", async () => {
    const f = await failedJob();
    expect(linear.stateOf(f.issue.id).name).toBe("In Progress");
    expect(await ingest(deps(), relabeled(f, 2_000))).toMatchObject({ kind: "intent", job: f.job, state: { ok: true } });
    expect(await retries(f.job)).toHaveLength(1);
    const fresh = linear.seedIssue({ state: "In Progress" });
    const event = delivered(linear.issueDelivery(fresh.id, "update", alice, linear.label(fresh.id, "factory", alice).updatedFrom));
    expect(await ingest(deps(), event)).toEqual({ kind: "dropped", why: "withdrawn" });
  });

  test("a relabel after the last attempt failed is refused once in Linear's words, naming the limit", async () => {
    const f = await failedJob();
    linear.move(f.issue.id, "Todo", owner);
    for (let n = 1; n < MAX_ATTEMPTS; n++) {
      await retryFailedJob(pg.db, f.job);
      await fail(f.job, n + 1);
    }
    const event = relabeled({ issue: f.issue, failedAt: await stageAtOf(f.job) }, 2_000);
    expect(await ingest(deps(), event)).toEqual({ kind: "refused", ref: { source: "linear", issue: f.issue.id }, reason: "too_many_attempts" });
    await ingest(deps(), event);
    expect(commentsOn(f.issue.id)).toEqual([expect.stringContaining(`${MAX_ATTEMPTS} attempts`)]);
    expect(await retries(f.job)).toEqual([]);
  });

  test("mark moves the issue through the team's states, keeps the factory label through a failure, and a repeat writes nothing", async () => {
    const link = linkFor();
    linear.labelNamed("factory-failed");
    const issue = linear.seedIssue({ labels: ["factory"] });
    const ref = { source: "linear", issue: issue.id } as const;
    const at = async (state: Parameters<typeof link.mark>[1]) => {
      await link.mark(ref, state);
      return { state: linear.stateOf(issue.id).name, labels: linear.labelNamesOf(issue.id).sort() };
    };
    expect(await at("started")).toEqual({ state: "In Progress", labels: ["factory"] });
    expect(await at("review")).toEqual({ state: "In Review", labels: ["factory"] });
    expect(await at("failed")).toEqual({ state: "Todo", labels: ["factory", "factory-failed"] });
    const writes = linear.writesTo(issue.id).length;
    expect(await at("failed"), "a repeat").toEqual({ state: "Todo", labels: ["factory", "factory-failed"] });
    expect(linear.writesTo(issue.id), "writes nothing").toHaveLength(writes);
    linear.unlabel(issue.id, "factory", alice);
    expect(await at("working"), "a dashboard retry puts the label back and drops factory-failed").toEqual({ state: "In Progress", labels: ["factory"] });
    expect(await at("stopped")).toEqual({ state: "Todo", labels: ["factory"] });
    await at("working");
    expect(await at("stopped_from_thread"), "a stop from the issue moves it back without touching its labels").toEqual({ state: "Todo", labels: ["factory"] });
    expect(await at("done")).toEqual({ state: "Done", labels: ["factory"] });
  });

  test("mark reads every label of an issue with more than one page of them before it adds or removes factory-failed", async () => {
    const link = linkFor();
    linear.labelNamed("factory-failed");
    const many = Array.from({ length: 24 }, (_, i) => `tag-${i}`);
    const issue = linear.seedIssue({ labels: [...many, "factory", "factory-failed"] });
    const ref = { source: "linear", issue: issue.id } as const;
    await link.mark(ref, "working");
    expect(linear.labelNamesOf(issue.id)).not.toContain("factory-failed");
    expect(linear.labelNamesOf(issue.id)).toContain("factory");
  });

  test("mark with a key from another workspace fails instead of settling as if the issue were gone", async () => {
    const issue = linear.seedIssue({ labels: ["factory"] });
    linear.issue(issue.id).deleted = true;
    await expect(linkFor(web, crypto.randomUUID()).mark({ source: "linear", issue: issue.id }, "done")).rejects.toMatchObject({ kind: "auth" });
  });

  test("a pull request opened or merged after a failure clears factory-failed, so a finished issue does not look failed", async () => {
    const link = linkFor();
    linear.labelNamed("factory-failed");
    const reviewed = linear.seedIssue({ labels: ["factory"] });
    const merged = linear.seedIssue({ labels: ["factory"] });
    for (const issue of [reviewed, merged]) await link.mark({ source: "linear", issue: issue.id }, "failed");
    await link.mark({ source: "linear", issue: reviewed.id }, "review");
    await link.mark({ source: "linear", issue: merged.id }, "done");
    expect({ state: linear.stateOf(reviewed.id).name, labels: linear.labelNamesOf(reviewed.id) }).toEqual({ state: "In Review", labels: ["factory"] });
    expect({ state: linear.stateOf(merged.id).name, labels: linear.labelNamesOf(merged.id) }).toEqual({ state: "Done", labels: ["factory"] });
  });

  test("a canceled issue stays canceled through a failure or a stop, and moves only for a merge or a retry", async () => {
    const link = linkFor();
    const issue = linear.seedIssue({ labels: ["factory"], state: "Canceled" });
    const ref = { source: "linear", issue: issue.id } as const;
    await link.mark(ref, "failed");
    await link.mark(ref, "stopped");
    await link.mark(ref, "stopped_from_thread");
    await link.mark(ref, "review");
    expect(linear.stateOf(issue.id).name).toBe("Canceled");
    await link.mark(ref, "done");
    expect(linear.stateOf(issue.id).name).toBe("Done");
    const archived = linear.seedIssue({ labels: ["factory"] });
    linear.issue(archived.id).archivedAt = new Date().toISOString();
    await link.mark({ source: "linear", issue: archived.id }, "working");
    expect(linear.writesTo(archived.id), "an archived issue is left alone").toEqual([]);
  });

  test("a team with no In Review state leaves the issue where it is when the pull request opens", async () => {
    const link = linkFor();
    const team = linear.addTeam("OPS", [["Ready", "unstarted"], ["Doing", "started"], ["Shipped", "completed"]]);
    const issue = linear.seedIssue({ labels: ["factory"], state: "Ready", teamId: team.id });
    const ref = { source: "linear", issue: issue.id } as const;
    await link.mark(ref, "started");
    expect(linear.stateOf(issue.id).name).toBe("Doing");
    await link.mark(ref, "review");
    expect(linear.stateOf(issue.id).name).toBe("Doing");
    await link.mark(ref, "done");
    expect(linear.stateOf(issue.id).name).toBe("Shipped");
  });

  test("the poll reaches a labeled issue whose webhook was missed past a full page of issues the factory already filed", async () => {
    const workspace = new FakeLinear();
    const person = workspace.addUser("Pat Person");
    for (let i = 0; i < 50; i++) {
      const filed = workspace.seedIssue({ labels: ["factory"] });
      await claimJob(pg.db, { source: "linear", externalId: filed.id, task: "Filed already", repo: web, claimedBy: linearActor(person.id, person.name), harness: "claude", model: null }, 1_000);
    }
    const missed = workspace.seedIssue();
    workspace.label(missed.id, "factory", person);
    const link = linearLink(linearClient(workspace.apiKey, { fetch: workspace.fetch }), pg.db, { defaultRepo: web, organizationId: workspace.organization.id }, { maxGets: 4, maxNewClaims: 10 });
    const events: SourceEvent[] = [];
    for await (const event of link.scan!(await pollTargets(pg.db, "linear"), { tick: 0, log: () => {} })) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ kind: "file", ref: { source: "linear", issue: missed.id } }));
  });
});
