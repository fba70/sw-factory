import { type Action, actorOf, type Principal, RepoFullName } from "@factory/core";
import { claimJob, createDatabase, type Database, joinMember, readStream, recordIntent, jobStream, schema, seedRepo } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, NO_LIMIT, started as startedJob, type TestDatabase } from "@factory/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, mockModule, test } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import * as email from "../../../../email";
import * as services from "../../../../services";

const OWNER: Principal = { id: "owner1", actor: actorOf("owner1"), email: "octocat@example.com", role: "owner" };
const asked: Action[] = [];
const kicked: { name: string; args: unknown[] }[] = [];
let database: Database | undefined;
const mails: email.Mail[] = [];
let mailFails = false;

mockModule(import.meta.resolve("../../../../principal"), ({
  requireCan: async (action: Action) => {
    asked.push(action);
    return { ...OWNER, sessionId: "s1" };
  },
}));
mockModule(import.meta.resolve("../../../../email"), ({
  ...email,
  mailer: () => async (mail: email.Mail) => {
    if (mailFails) throw new Error("Nylas answered 500");
    mails.push(mail);
  },
}));
mockModule(import.meta.resolve("next/cache"), ({ revalidatePath: () => {} }));
mockModule(import.meta.resolve("../../../../services"), ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
  tasks: async () => ({
    start: async (name: string, args: unknown[]) => {
      kicked.push({ name, args });
      return { runId: "trn-1" };
    },
  }),
}));

process.env.FACTORY_OWNER_EMAIL = "octocat@example.com";
process.env.BETTER_AUTH_SECRET ??= "test-secret-at-least-thirty-two-characters";
process.env.GITHUB_CLIENT_ID ??= "id";
process.env.GITHUB_CLIENT_SECRET ??= "secret";
process.env.BETTER_AUTH_URL ??= "http://factory.test";

const { invite, remove } = await import("./actions");

const formOf = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
};

describeDb("the Members screen's actions", () => {
  let pg: TestDatabase;

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 2);
    await seedRepo(database.db, RepoFullName.parse("acme/web"));
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("invite asks for manage_members and mails the address where to sign in", async () => {
    asked.length = 0;
    const state = await invite({ kind: "idle" }, formOf({ email: " Hubot@Example.com", requestId: randomUUID() }));
    expect(asked).toEqual(["manage_members"]);
    if (state.kind !== "invited") throw new Error(`invite was ${JSON.stringify(state)}`);
    expect(state).toEqual({ kind: "invited", email: "hubot@example.com", mailed: true, signInUrl: "http://factory.test/sign-in" });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "hubot@example.com" });
    expect(mails[0]!.text.join(" ")).toContain("http://factory.test/sign-in");
  });

  test("an invite whose mail fails still stands, and the owner is told to pass the link on", async () => {
    mailFails = true;
    try {
      expect(await invite({ kind: "idle" }, formOf({ email: "nomail@example.com", requestId: randomUUID() }))).toMatchObject({ kind: "invited", mailed: false, signInUrl: "http://factory.test/sign-in" });
    } finally {
      mailFails = false;
    }
    expect((await database!.db.select({ state: schema.members.state }).from(schema.members).where(eq(schema.members.email, "nomail@example.com")))[0]).toEqual({ state: "invited" });
  });

  test.each([
    ["octocat@example.com", "octocat@example.com is already the owner."],
    ["not an address", "That is not an email address."],
  ])("invite refuses %p with a reason", async (email, message) => {
    expect(await invite({ kind: "idle" }, formOf({ email, requestId: randomUUID() }))).toEqual({ kind: "error", message: expect.stringContaining(message) });
  });

  test("removing a member hands back, as the owner, every job they drive", async () => {
    const db = database!.db;
    const state = await invite({ kind: "idle" }, formOf({ email: "mona@example.test", requestId: randomUUID() }));
    expect(state.kind).toBe("invited");
    expect(await joinMember(db, { email: "mona@example.test", userId: "mona1", atVersion: 1 })).toBe("joined");
    await db.insert(schema.users).values({ id: "mona1", name: "Mona", email: "mona@example.test" });
    const job = startedJob(await claimJob(db, { source: "dashboard", externalId: randomUUID(), task: "Add a README", repo: RepoFullName.parse("acme/web"), claimedBy: "mona" }, NO_LIMIT)).job;
    expect(await recordIntent(db, { actor: actorOf("mona1"), role: "member" }, job, { kind: "take_over", displaces: null, requestId: randomUUID() })).toMatchObject({ ok: true });

    asked.length = 0;
    kicked.length = 0;
    expect(await remove({ kind: "idle" }, formOf({ email: "mona@example.test", requestId: randomUUID() }))).toEqual({ kind: "removed" });
    expect(asked).toEqual(["manage_members"]);
    expect((await db.select({ driver: schema.jobs.driver }).from(schema.jobs).where(eq(schema.jobs.id, job)))[0]).toEqual({ driver: null });
    const changes = (await readStream(db, jobStream(job))).filter((e) => e.type === "driver.changed").map((e) => e.payload);
    expect(changes.at(-1)).toMatchObject({ how: "force", driver: null, previous: actorOf("mona1"), by: OWNER.actor });
    expect(kicked, "the handed-back job is kicked").toEqual([{ name: "advanceJob", args: [{ job }] }]);
  });

  test("a stale tab's Invite again after a revoke is refused and does not invite the address again", async () => {
    const db = database!.db;
    expect((await invite({ kind: "idle" }, formOf({ email: "lisa@example.test", requestId: randomUUID() }))).kind).toBe("invited");
    expect(await remove({ kind: "idle" }, formOf({ email: "lisa@example.test", requestId: randomUUID(), version: "1" }))).toEqual({ kind: "removed" });
    const state = await invite({ kind: "idle" }, formOf({ email: "lisa@example.test", requestId: randomUUID(), version: "1" }));
    expect(state).toEqual({ kind: "stale", message: expect.stringContaining("changed in another tab") });
    expect((await db.select({ state: schema.members.state }).from(schema.members).where(eq(schema.members.email, "lisa@example.test")))[0]).toEqual({ state: "removed" });
    expect(await remove({ kind: "idle" }, formOf({ email: "lisa@example.test", requestId: randomUUID(), version: "1" })), "a stale revoke is refused too").toEqual({ kind: "stale", message: expect.any(String) });
  });

  test("remove refuses an address with no seat", async () => {
    expect(await remove({ kind: "idle" }, formOf({ email: "nobody@example.com", requestId: randomUUID() }))).toEqual({ kind: "error", message: "That address has no seat." });
  });
});
