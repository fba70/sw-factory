import { type Actor, actorOf, AttemptNumber, CommandId, decideSignIn, type JobId, RepoFullName } from "@factory/core";
import { commandRequested } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { recordIntent } from "./intents";
import { claimJob } from "./jobs";
import { inviteMember, joinMember, listMembers, removeMember, seatFor } from "./members";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { checkRebuild } from "./projections";
import { readStream } from "./read";
import { seedRepo } from "./repos";
import { jobs, sessions, users } from "./schema";
import { insertEvents } from "./store";
import { attemptStream, jobStream, memberStream } from "./streams";

describeDb("members on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  const OWNER = actorOf("owner1");
  let n = 0;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 6);
    await seedRepo(pg.db, RepoFullName.parse("acme/web"));
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  type Person = { email: string; userId: string };
  const fresh = (): Person => ({ email: `member-${++n}@example.test`, userId: `user-${n}` });
  const invite = (email: string, requestId = randomUUID(), now = new Date()) => inviteMember(pg.db, { email, by: OWNER, requestId, ownerEmail: "octocat@example.test", now });
  const remove = (email: string, requestId = randomUUID()) => removeMember(pg.db, { email, by: OWNER, requestId, now: new Date() });
  const invited = async (now?: Date): Promise<Person> => {
    const person = fresh();
    expect((await invite(person.email, randomUUID(), now)).kind).toBe("invited");
    return person;
  };
  /** What the sign-in shell does: decide on the seat as read, and record a join against the version it read. */
  const signIn = async ({ email, userId }: Person) => {
    const seat = await seatFor(pg.db, email);
    const decision = decideSignIn({ email, userId, ownerEmail: "octocat@example.test", binding: null, seat, now: new Date() });
    if (decision.kind !== "join") return decision.kind === "refuse" ? decision.refusal.reason : decision.kind;
    return joinMember(pg.db, decision);
  };
  const typesOf = async (email: string) => (await readStream(pg.db, memberStream(email))).map((e) => e.type);
  const membersCheck = async () => (await checkRebuild(pg.db)).tables.find((t) => t.table === "members")!;

  test("an invite is keyed by the lowercase address, admits its user for good, and admits no other user on that address", async () => {
    const person = fresh();
    expect(await invite(`  ${person.email.toUpperCase()} `)).toMatchObject({ kind: "invited", email: person.email });
    expect(await seatFor(pg.db, person.email.toUpperCase())).toMatchObject({ state: "invited", email: person.email, version: 1 });
    expect(await signIn(person)).toBe("joined");
    expect(await seatFor(pg.db, person.email)).toMatchObject({ state: "active", userId: person.userId, version: 2 });
    expect(await signIn(person)).toBe("allow");
    expect(await signIn({ ...person, userId: "someone-else" })).toBe("not_invited");
  });

  test("an invite is open for seven days, and inviting again opens it for seven more", async () => {
    const person = await invited(new Date(Date.now() - 8 * 24 * 60 * 60 * 1000));
    expect(await signIn(person)).toBe("invite_expired");
    expect((await invite(person.email)).kind).toBe("invited");
    expect(await signIn(person)).toBe("joined");
  });

  test("two first sign-ins of one user converge on one join", async () => {
    const { email, userId } = await invited();
    const join = { email, userId, atVersion: 1 };
    expect(await Promise.all([joinMember(pg.db, join), joinMember(pg.db, join)])).toEqual(["joined", "joined"]);
    expect(await typesOf(email)).toEqual(["member.invited", "member.joined"]);

    const other = await invited();
    expect(await Promise.all([signIn(other), signIn(other)]), "a sign-in that reads the joined seat is simply admitted").toEqual(expect.arrayContaining(["joined"]));
    expect(await typesOf(other.email)).toEqual(["member.invited", "member.joined"]);
  });

  test("a join and a revoke race on the stream version: exactly one wins, and the loser sees the winner's seat", async () => {
    for (let round = 0; round < 4; round++) {
      const person = await invited();
      const [joined, removed] = await Promise.all([signIn(person), remove(person.email)]);
      expect(removed).toMatchObject({ kind: "removed" });
      const types = await typesOf(person.email);
      if (joined === "joined") {
        expect(removed).toMatchObject({ was: "member" });
        expect(types).toEqual(["member.invited", "member.joined", "member.removed"]);
      } else {
        expect(["stale", "not_invited"]).toContain(joined);
        expect(removed).toMatchObject({ was: "invited" });
        expect(types).toEqual(["member.invited", "member.removed"]);
      }
      expect(await signIn(person), "the next try decides on the revoked seat").toBe("not_invited");
      expect(await seatFor(pg.db, person.email)).toMatchObject({ state: "removed" });
    }
  });

  test("a join decided before a revoke is stale, not recorded", async () => {
    const person = await invited();
    const seat = await seatFor(pg.db, person.email);
    await remove(person.email);
    expect(await joinMember(pg.db, { ...person, atVersion: seat!.version })).toBe("stale");
    expect(await signIn(person)).toBe("not_invited");
  });

  test("a removed member can be invited again on the same stream", async () => {
    const person = await invited();
    expect(await signIn(person)).toBe("joined");
    expect(await remove(person.email)).toMatchObject({ kind: "removed", was: "member" });
    expect(await signIn(person)).toBe("not_invited");
    expect((await invite(person.email)).kind).toBe("invited");
    expect(await signIn(person)).toBe("joined");
    expect(await typesOf(person.email)).toEqual(["member.invited", "member.joined", "member.removed", "member.invited", "member.joined"]);
    expect(await seatFor(pg.db, person.email)).toMatchObject({ state: "active", version: 5 });
  });

  test("an Invite again from a page that missed a revoke is stale and leaves the seat removed", async () => {
    const { email } = await invited();
    const shown = (await seatFor(pg.db, email))!.version;
    await remove(email);
    const again = (basedOn: number) => inviteMember(pg.db, { email, by: OWNER, requestId: randomUUID(), ownerEmail: "octocat@example.test", now: new Date(), basedOn });
    expect(await again(shown)).toEqual({ kind: "stale" });
    expect(await typesOf(email)).toEqual(["member.invited", "member.removed"]);
    expect(await seatFor(pg.db, email)).toMatchObject({ state: "removed", version: 2 });
    expect((await again(2)).kind, "a page that shows the revoke can invite again").toBe("invited");
  });

  test("a revoke from a page that missed a join is stale, and a repeat of an applied revoke is not", async () => {
    const person = await invited();
    const { email } = person;
    const shown = (await seatFor(pg.db, email))!.version;
    expect(await signIn(person)).toBe("joined");
    expect(await removeMember(pg.db, { email, by: OWNER, requestId: randomUUID(), now: new Date(), basedOn: shown })).toEqual({ kind: "stale" });
    expect(await seatFor(pg.db, email)).toMatchObject({ state: "active" });

    const requestId = randomUUID();
    const current = (await seatFor(pg.db, email))!.version;
    expect(await removeMember(pg.db, { email, by: OWNER, requestId, now: new Date(), basedOn: current })).toMatchObject({ kind: "removed", was: "member" });
    expect(await removeMember(pg.db, { email, by: OWNER, requestId, now: new Date(), basedOn: current }), "a retried revoke converges").toMatchObject({ kind: "removed", was: "removed" });
  });

  test("an invite refuses the owner, an active member and a malformed address, and a repeated request writes nothing", async () => {
    const person = await invited();
    expect(await invite("OctoCat@Example.test")).toEqual({ kind: "refused", reason: "is_owner" });
    expect(await invite("not an address")).toEqual({ kind: "refused", reason: "bad_email" });
    await signIn(person);
    expect(await invite(person.email)).toEqual({ kind: "refused", reason: "already_member" });
    const requestId = randomUUID();
    const other = fresh().email;
    expect((await invite(other, requestId)).kind).toBe("invited");
    expect(await invite(other, requestId)).toEqual({ kind: "repeated" });
    expect(await typesOf(other)).toEqual(["member.invited"]);
  });

  /** A joined member with a user and a live session, as a sign-in leaves them. */
  const member = async () => {
    const person = await invited();
    const { email, userId } = person;
    await signIn(person);
    await pg.db.insert(users).values({ id: userId, name: "", email });
    await pg.db.insert(sessions).values({ id: `s-${userId}`, token: `t-${userId}`, userId, expiresAt: new Date(Date.now() + 60_000) });
    return { email, userId, me: { actor: actorOf(userId), role: "member" } as const };
  };
  const claim = async () => started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Add a README", repo: RepoFullName.parse("acme/web"), claimedBy: "owner" }, NO_LIMIT)).job;
  const driverOf = async (job: JobId) => (await pg.db.select({ driver: jobs.driver }).from(jobs).where(eq(jobs.id, job)))[0]?.driver;
  const takeOver = (me: Actor, job: JobId) => recordIntent(pg.db, me, job, { kind: "take_over", displaces: null, requestId: randomUUID() });

  test("removing a member ends their sessions and hands back every job they drive in the same transaction", async () => {
    const { email, userId, me } = await member();
    const jobsHeld = [await claim(), await claim()];
    for (const job of jobsHeld) expect(await takeOver(me, job)).toMatchObject({ ok: true });

    const requestId = randomUUID();
    expect(await remove(email, requestId)).toEqual({ kind: "removed", email, was: "member", handedBack: [...jobsHeld].sort() });
    expect(await pg.db.select().from(sessions).where(eq(sessions.userId, userId))).toEqual([]);
    for (const job of jobsHeld) {
      expect(await driverOf(job)).toBeNull();
      const changes = (await readStream(pg.db, jobStream(job))).filter((e) => e.type === "driver.changed").map((e) => e.payload);
      expect(changes.at(-1)).toMatchObject({ how: "force", driver: null, previous: me.actor, by: OWNER });
    }
    const [removed] = (await readStream(pg.db, memberStream(email))).filter((e) => e.type === "member.removed");
    const [handBack] = (await readStream(pg.db, jobStream(jobsHeld[0]!))).filter((e) => e.type === "driver.changed").slice(-1);
    expect(handBack!.createdAt, "now() is the transaction's start, so equal stamps mean one commit").toEqual(removed!.createdAt);

    expect(await remove(email, requestId)).toEqual({ kind: "removed", email, was: "removed", handedBack: [] });
    expect(await remove(email)).toEqual({ kind: "removed", email, was: "removed", handedBack: [] });
    expect(await typesOf(email)).toEqual(["member.invited", "member.joined", "member.removed"]);
    expect(await remove("never-invited@example.test")).toEqual({ kind: "refused", reason: "not_invited" });

    expect((await invite(email)).kind).toBe("invited");
    for (const job of jobsHeld) expect(await driverOf(job), "a re-invite finds no job left held").toBeNull();
    expect(await takeOver(me, jobsHeld[0]!), "a removed member cannot take a job back").toEqual({ ok: false, refusal: "role" });
  });

  test("a removal hands back a job while the member's command still runs, and the steer names that command", async () => {
    const { email, me } = await member();
    const job = await claim();
    expect(await takeOver(me, job)).toMatchObject({ ok: true });
    const id = CommandId.parse(`cmd_${"c".repeat(24)}`);
    await pg.db.transaction((tx) => insertEvents(tx, attemptStream(job, AttemptNumber.parse(1)), [{ type: commandRequested, source: "web", payload: { id, text: "bun run codegen", by: me.actor, request_id: randomUUID() } }]));
    expect(await recordIntent(pg.db, { actor: OWNER, role: "owner" }, job, { kind: "hand_back", note: null, requestId: randomUUID() }), "the owner's own hand back waits for the command").toEqual({ ok: false, refusal: "command_open" });

    expect(await remove(email)).toMatchObject({ kind: "removed", handedBack: [job] });
    expect(await driverOf(job)).toBeNull();
    const [steer] = (await readStream(pg.db, jobStream(job))).filter((e) => e.type === "control.requested").map((e) => e.payload as { kind: string; text: string });
    expect(steer?.kind).toBe("steer");
    expect(steer?.text).toContain("bun run codegen");
    expect(steer?.text).toContain("still running");
  });

  test("a take over racing the member's removal never leaves the removed member driving", async () => {
    for (let round = 0; round < 6; round++) {
      const { email, me } = await member();
      const job = await claim();
      const [taken] = await Promise.all([takeOver(me, job), remove(email)]);
      expect(await driverOf(job), `round ${round}: the take over was ${JSON.stringify(taken)}`).toBeNull();
      if (!taken.ok) expect(taken).toEqual({ ok: false, refusal: "role" });
    }
  });

  test("a double-submitted invite writes once, so only one mail goes out", async () => {
    for (let round = 0; round < 6; round++) {
      const requestId = randomUUID();
      const { email } = fresh();
      const results = await Promise.all([invite(email, requestId), invite(email, requestId)]);
      expect(results.map((r) => r.kind).sort(), `round ${round}`).toEqual(["invited", "repeated"]);
    }
  });

  test("the members table is a fold of the seat streams", async () => {
    expect((await listMembers(pg.db)).length).toBeGreaterThan(0);
    const check = await membersCheck();
    expect(check.rows).toBe((await listMembers(pg.db)).length);
    expect(check.differing).toEqual({});
  });
});
