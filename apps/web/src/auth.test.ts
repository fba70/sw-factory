import { actorOf } from "@factory/core";
import { setTimeout as sleep } from "node:timers/promises";
import { migrate } from "@factory/db/migrate";
import { createDatabase, type Database, disconnectGitHubAccount, gitHubAccountOf, inviteMember, linkIdentity, principalOfGitHubUser, removeMember, schema, seatFor } from "@factory/db";
import { describeDb, freshDatabase, linkRequestId, type TestDatabase } from "@factory/testing";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "@factory/testing/test";
import { eq } from "drizzle-orm";
import { authConfig, decideAndRecordSignIn, deniedPath, HTTP_AUTH_ROUTES } from "./auth";
import { requestCode, SIGN_IN_LIMITS } from "./sign-in";
import { callbackRequest, codeFor, connectGitHub, enter, HUBOT, MEMBER_EMAIL, OCTOCAT, OWNER_EMAIL, signIn, TEST_BASE as BASE, testAuth, tryGitHubSignIn } from "./test-sign-in";

const ENV = { BETTER_AUTH_SECRET: "test-secret-at-least-thirty-two-characters", BETTER_AUTH_URL: BASE, GITHUB_CLIENT_ID: "dummy-client-id", GITHUB_CLIENT_SECRET: "secret" };

describe("authConfig", () => {
  test("names every missing variable", () => {
    expect(() => authConfig({ GITHUB_CLIENT_ID: "id" })).toThrow("set BETTER_AUTH_SECRET, BETTER_AUTH_URL, GITHUB_CLIENT_SECRET.");
  });

  test("needs the mail settings in production only", () => {
    expect(authConfig(ENV).baseURL).toBe(BASE);
    expect(() => authConfig({ ...ENV, NODE_ENV: "production" })).toThrow("set NYLAS_API_KEY, NYLAS_GRANT_ID or EMAIL_FROM.");
    expect(authConfig({ ...ENV, NODE_ENV: "production", NYLAS_API_KEY: "key", EMAIL_FROM: "codes@example.com" }).baseURL).toBe(BASE);
  });

  test("leaves the owner's address optional, so its absence is a refusal rather than a crash", () => {
    expect(authConfig(ENV).ownerEmail).toBeUndefined();
    expect(authConfig({ ...ENV, FACTORY_OWNER_EMAIL: OWNER_EMAIL }).ownerEmail).toBe(OWNER_EMAIL);
  });
});

test("deniedPath sends a signed-out request to sign-in and a refused one to the refusal page with its reason", () => {
  expect(deniedPath({ kind: "signed_out" })).toBe("/sign-in");
  expect(deniedPath({ kind: "refused", refusal: { reason: "invite_expired" } })).toBe("/sign-in/error?error=invite_expired");
});

describeDb("sign-in on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  const OWNER = actorOf("owner");
  const DAY = 24 * 60 * 60 * 1000;
  const STRAY = "stray";
  const headersOf = (cookie: string) => new Headers({ cookie });
  const counts = async () => ({ users: (await pg.db.select().from(schema.users)).length, sessions: (await pg.db.select().from(schema.sessions)).length });
  const binding = async () => pg.db.select({ userId: schema.ownerBinding.userId, email: schema.ownerBinding.email }).from(schema.ownerBinding);
  const userOf = async (email: string) => (await pg.db.select().from(schema.users).where(eq(schema.users.email, email)))[0]!;
  const sessionsOf = async (userId: string) => pg.db.select({ id: schema.sessions.id }).from(schema.sessions).where(eq(schema.sessions.userId, userId));
  const invite = async (email: string, now = new Date()) => {
    const invited = await inviteMember(pg.db, { email, by: OWNER, requestId: crypto.randomUUID(), ownerEmail: OWNER_EMAIL, now });
    expect(invited.kind).toBe("invited");
  };
  const remove = (email: string) => removeMember(pg.db, { email, by: OWNER, requestId: crypto.randomUUID(), now: new Date() });
  async function insertStray(): Promise<void> {
    const expiresAt = new Date(Date.now() + 3_600_000);
    await pg.db.insert(schema.users).values({ id: STRAY, name: "", email: "stray@example.com", emailVerified: true });
    await pg.db.insert(schema.sessions).values({ id: "stray-session", token: "stray-token", userId: STRAY, expiresAt });
  }

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
  });
  afterEach(async () => {
    for (const table of [schema.users, schema.ownerBinding, schema.members, schema.events, schema.verifications, schema.rateLimits]) await pg.db.delete(table);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  describe("a code by email", () => {
    test("signs the owner up, and in again, whatever the case of the address", async () => {
      const site = testAuth(pg.db);
      const cookie = await signIn(site, "OctoCat@Example.com");
      const user = await userOf(OWNER_EMAIL);
      expect(user).toMatchObject({ emailVerified: true });
      const [session] = await sessionsOf(user.id);
      expect(await site.auth.admit(headersOf(cookie))).toEqual({ kind: "admitted", principal: { id: user.id, actor: actorOf(user.id), email: OWNER_EMAIL, role: "owner" }, sessionId: session!.id });
      expect(await binding()).toEqual([{ userId: user.id, email: OWNER_EMAIL }]);
      await signIn(site);
      expect(await counts()).toEqual({ users: 1, sessions: 2 });
    });

    test("is stored only as a hash, and is right once", async () => {
      const site = testAuth(pg.db);
      const code = (await codeFor(site, OWNER_EMAIL))!;
      const stored = await pg.db.select({ value: schema.verifications.value }).from(schema.verifications);
      expect(stored).toHaveLength(1);
      expect(stored[0]!.value).not.toContain(code);
      expect(await enter(site, OWNER_EMAIL, ` ${code.slice(0, 3)} ${code.slice(3)} `), "spaces from a paste are fine").toEqual({ kind: "signed_in" });
      expect(await enter(site, OWNER_EMAIL, code)).toEqual({ kind: "wrong_code" });
      expect(await counts()).toEqual({ users: 1, sessions: 1 });
    });

    test("is dead after three wrong tries, after five minutes, and once a newer one is sent", async () => {
      const site = testAuth(pg.db);
      const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
      const first = (await codeFor(site, OWNER_EMAIL))!;
      for (let i = 0; i < 3; i++) expect(await enter(site, OWNER_EMAIL, wrong(first))).toEqual({ kind: "wrong_code" });
      expect(await enter(site, OWNER_EMAIL, first)).toEqual({ kind: "spent" });

      const second = (await codeFor(site, OWNER_EMAIL))!;
      await pg.db.update(schema.verifications).set({ expiresAt: new Date(Date.now() - 1_000) });
      expect(await enter(site, OWNER_EMAIL, second)).toMatchObject({ kind: expect.stringMatching(/^(expired|wrong_code)$/) });

      const third = (await codeFor(site, OWNER_EMAIL))!;
      const fourth = (await codeFor(site, OWNER_EMAIL))!;
      if (third !== fourth) expect(await enter(site, OWNER_EMAIL, third)).toEqual({ kind: "wrong_code" });
      expect(await enter(site, OWNER_EMAIL, fourth)).toEqual({ kind: "signed_in" });
    });

    test("goes to no address without access, and the answers do not tell", async () => {
      const site = testAuth(pg.db);
      await invite("late@example.com", new Date(Date.now() - 8 * DAY));
      for (const email of ["nobody@example.com", "late@example.com"]) {
        expect(await codeFor(site, email)).toBeNull();
        expect(await enter(site, email, "123456")).toEqual({ kind: "wrong_code" });
      }
      expect(site.mails).toEqual([]);
      expect(await counts()).toEqual({ users: 0, sessions: 0 });
    });

    test("is refused after it was sent, when the invite was revoked in between, and leaves no user", async () => {
      const site = testAuth(pg.db);
      await invite(MEMBER_EMAIL);
      const code = (await codeFor(site, MEMBER_EMAIL))!;
      await remove(MEMBER_EMAIL);
      expect(await enter(site, MEMBER_EMAIL, code)).toEqual({ kind: "refused", reason: "not_invited" });
      expect(await counts()).toEqual({ users: 0, sessions: 0 });
    });

    test("needs an owner to be configured", async () => {
      expect(await codeFor(testAuth(pg.db, { ownerEmail: undefined }), OWNER_EMAIL)).toBeNull();
    });

    test("cannot be asked for without end, for one address or from one client", async () => {
      const site = testAuth(pg.db);
      const ask = (email: string, from: string) => requestCode(site.auth, pg.db, { email, headers: new Headers({ "x-forwarded-for": from }) });
      for (let i = 0; i < SIGN_IN_LIMITS.codesPerEmail; i++) expect(await ask(OWNER_EMAIL, `10.9.0.${i}`)).toBe("requested");
      expect(await ask(OWNER_EMAIL, "10.9.0.99")).toBe("limited");
      expect(await ask("nobody@example.com", "10.9.0.99"), "another address is not held back").toBe("requested");
      await Promise.all(Array.from({ length: SIGN_IN_LIMITS.codesPerClient }, (_, i) => ask(`n${i}@example.com`, "10.9.1.1")));
      expect(await ask("last@example.com", "10.9.1.1")).toBe("limited");
      await site.settled();
      expect(site.mails).toHaveLength(SIGN_IN_LIMITS.codesPerEmail);
    });

    test("cannot be guessed at without end, whatever client guesses", async () => {
      const site = testAuth(pg.db);
      for (let i = 0; i < SIGN_IN_LIMITS.triesPerEmail; i++) await enter(site, OWNER_EMAIL, "123456");
      expect(await enter(site, OWNER_EMAIL, (await codeFor(site, OWNER_EMAIL))!)).toEqual({ kind: "limited" });
    });
  });

  describe("the owner", () => {
    test("who is replaced in the settings loses every session on the next request, and the new one takes the binding", async () => {
      const before = testAuth(pg.db);
      const cookie = await signIn(before);
      await signIn(before);
      await insertStray();
      const after = testAuth(pg.db, { ownerEmail: MEMBER_EMAIL });
      expect(await after.auth.admit(headersOf(cookie))).toEqual({ kind: "refused", refusal: { reason: "not_invited" } });
      expect(await after.auth.admit(headersOf(cookie))).toEqual({ kind: "signed_out" });
      const next = await signIn(after, MEMBER_EMAIL);
      expect(await after.auth.admit(headersOf(next))).toMatchObject({ kind: "admitted", principal: { role: "owner" } });
      expect(await binding()).toEqual([{ userId: (await userOf(MEMBER_EMAIL)).id, email: MEMBER_EMAIL }]);
      expect(await sessionsOf(STRAY), "nobody else's sessions end").toHaveLength(1);
    });

    test("handing over purges the former owner's sessions at once", async () => {
      await signIn(testAuth(pg.db));
      const former = await userOf(OWNER_EMAIL);
      await signIn(testAuth(pg.db, { ownerEmail: MEMBER_EMAIL }), MEMBER_EMAIL);
      expect(await sessionsOf(former.id)).toEqual([]);
    });

    test("is bound again from a live session when the binding is gone", async () => {
      const site = testAuth(pg.db);
      const cookie = await signIn(site);
      await pg.db.delete(schema.ownerBinding);
      expect(await site.auth.admit(headersOf(cookie))).toMatchObject({ kind: "admitted" });
      expect(await binding()).toHaveLength(1);
    });

    test("binding races converge on the owner", async () => {
      const rival = await pg.pool.connect();
      try {
        await rival.query("begin");
        await rival.query("insert into owner_binding (user_id, email) values ('former', 'former@example.com')");
        const decided = decideAndRecordSignIn(pg.db, OWNER_EMAIL, { id: "me", email: OWNER_EMAIL });
        while ((await rival.query("select 1 from pg_locks l join pg_database d on d.datname = current_database() where not l.granted and l.pid in (select pid from pg_stat_activity where datname = current_database())")).rowCount === 0) await sleep(5);
        await rival.query("commit");
        expect(await decided).toEqual({ kind: "allow", role: "owner" });
      } finally {
        rival.release();
      }
      expect(await binding()).toEqual([{ userId: "me", email: OWNER_EMAIL }]);
    });

    test("cannot be invited, so the owner always signs in as owner", async () => {
      expect(await inviteMember(pg.db, { email: "OCTOCAT@example.com", by: OWNER, requestId: crypto.randomUUID(), ownerEmail: OWNER_EMAIL, now: new Date() })).toEqual({ kind: "refused", reason: "is_owner" });
    });
  });

  describe("a member", () => {
    test("joins the seat with the first sign-in and needs no invite again", async () => {
      const site = testAuth(pg.db);
      await invite(MEMBER_EMAIL);
      const cookie = await signIn(site, MEMBER_EMAIL);
      const user = await userOf(MEMBER_EMAIL);
      expect(await seatFor(pg.db, MEMBER_EMAIL)).toMatchObject({ state: "active", userId: user.id, version: 2 });
      expect(await site.auth.admit(headersOf(cookie))).toMatchObject({ kind: "admitted", principal: { id: user.id, email: MEMBER_EMAIL, role: "member" } });
      await signIn(site, MEMBER_EMAIL);
      expect(await seatFor(pg.db, MEMBER_EMAIL)).toMatchObject({ version: 2 });
    });

    test("who is removed loses the sessions, gets no code, and no other way to a session", async () => {
      const site = testAuth(pg.db);
      await invite(MEMBER_EMAIL);
      const cookie = await signIn(site, MEMBER_EMAIL);
      await remove(MEMBER_EMAIL);
      expect(await site.auth.admit(headersOf(cookie))).toEqual({ kind: "signed_out" });
      expect(await codeFor(site, MEMBER_EMAIL)).toBeNull();
      const user = await userOf(MEMBER_EMAIL);
      await expect((await site.auth.$context).internalAdapter.createSession(user.id)).rejects.toMatchObject({ statusCode: 403, body: { code: "not_invited" } });
      expect(await site.auth.admitUser(user.id)).toEqual({ kind: "refused", refusal: { reason: "not_invited" } });
    });

    test("a user with no seat gets no session, and the sessions they hold end, whatever they linked", async () => {
      const { auth } = testAuth(pg.db);
      await insertStray();
      await linkIdentity(pg.db, STRAY, { provider: "slack", externalId: "U-STRAY", workspaceId: "T1", displayName: "Stray" }, linkRequestId());
      await expect((await auth.$context).internalAdapter.createSession(STRAY)).rejects.toMatchObject({ statusCode: 403 });
      expect(await sessionsOf(STRAY)).toEqual([]);
    });
  });

  describe("the GitHub connection", () => {
    test("asks GitHub for the identity only, keeps its id and login, and none of its tokens", async () => {
      const site = testAuth(pg.db);
      const cookie = await signIn(site);
      const { authorizeUrl, location, cookie: set } = await connectGitHub(site, cookie, OCTOCAT);
      expect(authorizeUrl.searchParams.get("scope")).toBe("read:user");
      expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/callback/github`);
      expect(location).toBe("/settings/account?github=connected");
      expect(set, "the callback signs nobody in").not.toContain("session_token");
      const user = await userOf(OWNER_EMAIL);
      expect(await gitHubAccountOf(pg.db, user.id)).toMatchObject({ gitHubId: OCTOCAT.id, login: "octocat" });
      expect(await pg.db.select({ access: schema.accounts.accessToken, refresh: schema.accounts.refreshToken, id: schema.accounts.idToken }).from(schema.accounts)).toEqual([{ access: null, refresh: null, id: null }]);
      expect(user, "the profile does not overwrite the user").toMatchObject({ email: OWNER_EMAIL, name: "" });
      expect(await principalOfGitHubUser(pg.db, OCTOCAT.id)).toMatchObject({ id: user.id, role: "owner" });
      expect(await counts()).toEqual({ users: 1, sessions: 1 });
    });

    test("accepts an account with another email address, and gives it up again", async () => {
      const site = testAuth(pg.db);
      const cookie = await signIn(site);
      expect((await connectGitHub(site, cookie, HUBOT)).location).toBe("/settings/account?github=connected");
      const user = await userOf(OWNER_EMAIL);
      const account = (await gitHubAccountOf(pg.db, user.id))!;
      await disconnectGitHubAccount(pg.db, "someone-else", account.linkId);
      expect(await gitHubAccountOf(pg.db, user.id)).not.toBeNull();
      await disconnectGitHubAccount(pg.db, user.id, account.linkId);
      expect(await gitHubAccountOf(pg.db, user.id)).toBeNull();
      expect(await principalOfGitHubUser(pg.db, HUBOT.id)).toBeNull();
    });

    test("follows a renamed account, refuses a second one, and refuses one that another user holds", async () => {
      const site = testAuth(pg.db);
      const owner = await signIn(site);
      await connectGitHub(site, owner, OCTOCAT);
      expect((await connectGitHub(site, owner, { ...OCTOCAT, login: "octocat-new" })).location).toBe("/settings/account?github=connected");
      expect(await gitHubAccountOf(pg.db, (await userOf(OWNER_EMAIL)).id)).toMatchObject({ login: "octocat-new" });
      const second = await connectGitHub(site, owner, HUBOT);
      expect(new URL(second.location, BASE).searchParams.get("error")).toBe("github_already_connected");

      await invite(MEMBER_EMAIL);
      const member = await signIn(site, MEMBER_EMAIL);
      const taken = await connectGitHub(site, member, OCTOCAT);
      expect(new URL(taken.location, BASE).searchParams.get("error")).toBe("account_already_linked_to_different_user");
      expect(await pg.db.select().from(schema.accounts)).toHaveLength(1);
    });

    test("is not made when the session that started it ended meanwhile", async () => {
      const site = testAuth(pg.db);
      const cookie = await signIn(site);
      const { location } = await connectGitHub(site, cookie, OCTOCAT, async () => {
        await pg.db.delete(schema.sessions);
      });
      expect(new URL(location, BASE).searchParams.get("github")).toBe("failed");
      expect(await pg.db.select().from(schema.accounts)).toEqual([]);
    });

    test("signs nobody in: not a stranger, not an account whose email is the owner's, not even a connected account", async () => {
      const site = testAuth(pg.db);
      const cookie = await signIn(site);
      for (const profile of [HUBOT, { ...HUBOT, email: OWNER_EMAIL }]) {
        const { location, cookie: set } = await tryGitHubSignIn(site, profile);
        expect(new URL(location, BASE).pathname).toBe("/sign-in/error");
        expect(set).not.toContain("session_token");
      }
      await connectGitHub(site, cookie, OCTOCAT);
      const { location, cookie: set } = await tryGitHubSignIn(site, { ...OCTOCAT, email: OWNER_EMAIL });
      expect(new URL(location, BASE).searchParams.get("error")).toBe("github_does_not_sign_in");
      expect(set).not.toContain("session_token");
      expect(await counts()).toEqual({ users: 1, sessions: 1 });
    });

    test("a callback nobody started creates no session", async () => {
      const response = await testAuth(pg.db).auth.handler(callbackRequest("made-up", ""));
      expect(response.headers.getSetCookie().join()).not.toContain("session_token");
      expect(await counts()).toEqual({ users: 0, sessions: 0 });
    });
  });

  test("only the GitHub callback is served over HTTP, even to the owner", async () => {
    expect(HTTP_AUTH_ROUTES).toEqual(["/api/auth/callback/github"]);
    const site = testAuth(pg.db);
    const cookie = await signIn(site);
    const paths = ["/sign-in/social", "/sign-in/email", "/sign-in/email-otp", "/email-otp/send-verification-otp", "/email-otp/verify-email", "/email-otp/request-email-change", "/sign-up/email", "/list-sessions", "/list-accounts", "/get-access-token", "/link-social", "/unlink-account", "/update-user", "/change-email", "/get-session", "/sign-out", "/delete-user", "/callback/slack"];
    for (const path of paths) {
      for (const method of ["GET", "POST"]) {
        const response = await site.auth.handler(new Request(`${BASE}/api/auth${path}`, { method, headers: { "content-type": "application/json", origin: BASE, cookie }, ...(method === "POST" ? { body: "{}" } : {}) }));
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
  });
});
