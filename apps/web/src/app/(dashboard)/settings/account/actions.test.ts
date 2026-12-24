import { createDatabase, type Database, identitiesOf, linkIdentity, schema } from "@factory/db";
import { eq } from "drizzle-orm";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, linkRequestId, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, mockModule, test } from "@factory/testing/test";
import { redirect } from "next/navigation";
import type { LinkClient } from "../../../../identity-links/link-flow";
import { linkProviders } from "../../../../identity-links/providers";
import * as services from "../../../../services";

let signedIn = false;
const deleted: { id: string }[] = [];
let database: Database | undefined;
let client: LinkClient | null = null;

mockModule(import.meta.resolve("../../../../principal"), ({
  requirePrincipal: async () => (signedIn ? { id: "user-1", sessionId: "session-1" } : redirect("/sign-in")),
}));
mockModule(import.meta.resolve("../../../../auth"), ({
  auth: () => ({ api: { deletePasskey: async ({ body }: { body: { id: string } }) => void deleted.push(body) } }),
}));
mockModule(import.meta.resolve("../../../../services"), ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
}));
mockModule(import.meta.resolve("../../../../identity-links/deps"), ({
  linkDeps: async (provider: "slack" | "linear") => ({
    db: database!.db,
    secret: "better-auth-secret-for-tests-0123456789",
    provider: linkProviders({ fetch, at: (url) => new URL(url) })[provider],
    client,
    redirectUri: `http://factory.test/account/link/${provider}/callback`,
    now: Date.now(),
  }),
}));
mockModule(import.meta.resolve("next/headers"), ({ headers: async () => new Headers() }));
mockModule(import.meta.resolve("next/cache"), ({ revalidatePath: () => {} }));

const { disconnectIdentity, removePasskey, startLinking } = await import("./actions");

const formOf = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
};

const thrownBy = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (thrown: unknown) => thrown,
  ) as Promise<{ digest?: string } | null>;

beforeEach(() => {
  signedIn = false;
  deleted.length = 0;
  client = null;
});

test("a signed-out request is sent to sign-in and removes nothing", async () => {
  expect((await thrownBy(removePasskey(formOf({ id: "pk-1" }))))?.digest).toStartWith("NEXT_REDIRECT;replace;/sign-in;");
  expect(deleted).toEqual([]);
});

test("a signed-in person removes the passkey they name", async () => {
  signedIn = true;
  await removePasskey(formOf({ id: "pk-1" }));
  expect(deleted).toEqual([{ id: "pk-1" }]);
});

describeDb("disconnecting a linked account", () => {
  let fresh: TestDatabase;

  beforeAll(async () => {
    fresh = await freshDatabase({ setup: migrate });
    database = createDatabase(fresh.url, 2);
    await database.db.insert(schema.users).values([
      { id: "user-1", name: "Octo", email: "octo@example.test", githubLogin: "octocat" },
      { id: "user-2", name: "Mona", email: "mona@example.test", githubLogin: "monalisa" },
    ]);
    await linkIdentity(database.db, "user-1", { provider: "slack", externalId: "U1", workspaceId: "T1", displayName: "Octo" }, linkRequestId());
    await linkIdentity(database.db, "user-1", { provider: "linear", externalId: "lin-1", workspaceId: "org-1", displayName: "Octo" }, linkRequestId());
    await linkIdentity(database.db, "user-2", { provider: "slack", externalId: "U2", workspaceId: "T1", displayName: "Mona" }, linkRequestId());
  });
  afterAll(async () => {
    await database?.end();
    database = undefined;
    await fresh?.drop();
  });

  test("unlinks only the signed-in person's own account for that provider, and a signed-out request unlinks nothing", async () => {
    const providers = async (userId: string) => (await identitiesOf(database!.db, userId)).map((l) => l.provider);
    const unlinked = async () =>
      (await database!.db.select({ stream: schema.events.stream, payload: schema.events.payload }).from(schema.events).where(eq(schema.events.type, "identity.unlinked"))).map((e) => [e.stream, e.payload]);
    const requestId = crypto.randomUUID();
    expect((await thrownBy(disconnectIdentity(formOf({ provider: "slack", requestId }))))?.digest).toStartWith("NEXT_REDIRECT;replace;/sign-in;");
    expect(await providers("user-1")).toEqual(["linear", "slack"]);

    signedIn = true;
    await disconnectIdentity(formOf({ provider: "slack", userId: "user-2", requestId }));
    expect(await providers("user-1")).toEqual(["linear"]);
    expect(await providers("user-2")).toEqual(["slack"]);
    expect(await unlinked(), "one identity.unlinked on the person's own account stream").toEqual([["account:user-1", { by: "user:user-1", request_id: requestId, provider: "slack" }]]);
    await disconnectIdentity(formOf({ provider: "slack", requestId }));
    expect(await unlinked(), "a resubmit of the same form writes nothing more").toHaveLength(1);
    expect(await thrownBy(disconnectIdentity(formOf({ provider: "github", requestId: crypto.randomUUID() }))), "only Slack and Linear links exist").not.toBeNull();
    expect(await thrownBy(disconnectIdentity(formOf({ provider: "linear" }))), "a form with no request id unlinks nothing").not.toBeNull();
    expect(await providers("user-1")).toEqual(["linear"]);
  });
});

describeDb("starting a link", () => {
  let fresh: TestDatabase;
  const states = async () => (await database!.db.select({ identifier: schema.verifications.identifier }).from(schema.verifications)).map((v) => v.identifier);

  beforeAll(async () => {
    fresh = await freshDatabase({ setup: migrate });
    database = createDatabase(fresh.url, 2);
  });
  afterAll(async () => {
    await database?.end();
    database = undefined;
    await fresh?.drop();
  });

  test("sends a signed-in person to the provider with a fresh state, and issues nothing for a signed-out one or an unconnected source", async () => {
    expect((await thrownBy(startLinking(formOf({ provider: "slack" }))))?.digest).toStartWith("NEXT_REDIRECT;replace;/sign-in;");
    signedIn = true;
    expect((await thrownBy(startLinking(formOf({ provider: "slack" }))))?.digest).toStartWith("NEXT_REDIRECT;replace;/settings/account?link=not_connected&provider=slack;");
    expect(await states()).toEqual([]);

    client = { clientId: "slack-client", clientSecret: "slack-secret", workspaceId: "T1" };
    const digest = (await thrownBy(startLinking(formOf({ provider: "slack" }))))?.digest ?? "";
    const authorize = new URL(digest.split(";")[2]!);
    expect(authorize.origin + authorize.pathname).toBe("https://slack.com/openid/connect/authorize");
    expect(authorize.searchParams.get("team")).toBe("T1");
    expect(await states()).toHaveLength(1);
    expect((await states())[0]).toStartWith("link:slack:");
    expect(await thrownBy(startLinking(formOf({ provider: "github" }))), "only Slack and Linear links exist").not.toHaveProperty("digest");
  });
});
