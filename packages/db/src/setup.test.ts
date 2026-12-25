import { actorOf, RepoFullName } from "@factory/core";
import { describeDb, freshDatabase, NO_LIMIT, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { saveConnection } from "./connections";
import { saveGitHubApp, setWebhookSecret } from "./github-app";
import { claimJob } from "./jobs";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { accounts, events, repos, users } from "./schema";
import { sealingKeysFrom } from "./sealed";
import { confirmKeyBackup } from "./key-backup";
import { loadSetupFacts } from "./setup";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
const SECRET = "setup-test";
const REPO = RepoFullName.parse("acme/web");
const OWNER = "owner-without-github";
const BARE = { gatewayKey: false, agentImage: false };

describeDb("the setup facts on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  test("the GitHub account fact is true only for the user who connected one", async () => {
    await pg.db.insert(users).values([
      { id: "holder", name: "Octo Cat", email: "octocat@example.test" },
      { id: "bare", name: "Mona", email: "mona@example.test" },
    ]);
    expect((await loadSetupFacts(pg.db, keys, BARE, "holder")).gitHubAccount).toBe(false);
    await pg.db.insert(accounts).values({ id: "acc-1", userId: "holder", providerId: "github", accountId: "583231", login: "octocat" });
    expect((await loadSetupFacts(pg.db, keys, BARE, "holder")).gitHubAccount).toBe(true);
    expect((await loadSetupFacts(pg.db, keys, BARE, "bare")).gitHubAccount).toBe(false);
  });

  test("each fact turns true from the row the step's own page writes", async () => {
    expect(await loadSetupFacts(pg.db, keys, BARE, OWNER)).toEqual({
      gitHubAccount: false,
      keyBackedUp: false,
      gitHubApp: false,
      webhookSecret: false,
      providerConnected: false,
      gatewayKey: false,
      agentImage: false,
      enabledRepo: false,
      anyJob: false,
      linear: "none",
      slack: "none",
    });

    await saveGitHubApp(pg.db, keys, { appId: 1, slug: "marshal-factory", htmlUrl: "https://github.com/apps/marshal-factory", ownerLogin: "octocat", clientId: "Iv1.1" }, { clientSecret: "c", webhookSecret: null, privateKey: "k" });
    expect(await loadSetupFacts(pg.db, keys, { gatewayKey: true, agentImage: true }, OWNER)).toMatchObject({ gitHubApp: true, webhookSecret: false, gatewayKey: true, agentImage: true });

    await setWebhookSecret(pg.db, keys, SECRET);
    expect((await loadSetupFacts(pg.db, keys, BARE, OWNER)).webhookSecret).toBe(true);

    await saveConnection(pg.db, keys, "codex", { method: "api_key", apiKey: "sk-test-4f2a" }, actorOf("owner-1"));
    await seedRepo(pg.db, REPO);
    await pg.db.update(repos).set({ enabled: false });
    expect(await loadSetupFacts(pg.db, keys, BARE, OWNER)).toMatchObject({ providerConnected: true, enabledRepo: false, anyJob: false });

    await pg.db.update(repos).set({ enabled: true });
    await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "first job", repo: REPO, claimedBy: "test" }, NO_LIMIT);
    expect(await loadSetupFacts(pg.db, keys, BARE, OWNER)).toMatchObject({ enabledRepo: true, anyJob: true });
  });

  test("the key backup fact turns true once the owner confirms, and a second confirmation writes nothing", async () => {
    await pg.db.insert(users).values([
      { id: "keeper", name: "Key Keeper", email: "keeper@example.test" },
      { id: "rebound", name: "Next Owner", email: "rebound@example.test" },
    ]);
    const confirmations = () => pg.db.select({ stream: events.stream, payload: events.payload }).from(events).where(eq(events.type, "key_backup.confirmed"));
    expect((await loadSetupFacts(pg.db, keys, BARE, "keeper")).keyBackedUp).toBe(false);
    const requestId = randomUUID();
    expect(await confirmKeyBackup(pg.db, "keeper", requestId)).toBe("confirmed");
    expect((await loadSetupFacts(pg.db, keys, BARE, "keeper")).keyBackedUp).toBe(true);
    expect(await confirmKeyBackup(pg.db, "keeper", requestId)).toBe("already");
    expect(await confirmKeyBackup(pg.db, "keeper", randomUUID()), "any later press, whatever its request").toBe("already");
    expect(await confirmKeyBackup(pg.db, "rebound", randomUUID()), "a rebound owner finds the first confirmation").toBe("already");
    expect(await confirmations()).toEqual([{ stream: "account:keeper", payload: { by: "user:keeper", request_id: requestId } }]);
  });
});
