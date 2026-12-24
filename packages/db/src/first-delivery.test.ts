import { parseDelivery } from "@factory/github";
import { describeDb, freshDatabase, signWebhook, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomBytes, randomUUID } from "node:crypto";
import { recentDeliveries, recordDelivery } from "./deliveries";
import { rotateWebhookSecret, saveGitHubApp, storedGitHubApp } from "./github-app";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { pruneDeliveries } from "./retention";
import { githubApp } from "./schema";
import { sealingKeysFrom } from "./sealed";

const SECRET = "first-delivery-test";
const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
const APP = { appId: 7, slug: "marshal-factory-7", htmlUrl: "https://github.com/apps/marshal-factory-7", ownerLogin: "octocat", clientId: "Iv1.7" };

function push() {
  const body = JSON.stringify({ ref: "refs/heads/feature", after: "a".repeat(40), repository: { full_name: "acme/web", default_branch: "main" } });
  const headers = new Headers({ "x-github-event": "push", "x-github-delivery": randomUUID(), "x-hub-signature-256": signWebhook(SECRET, body) });
  const parsed = parseDelivery(headers, new TextEncoder().encode(body), SECRET);
  if (parsed.kind !== "ok") throw new Error(`refused ${parsed.status}`);
  return parsed.delivery;
}

describeDb("the GitHub App's first delivery on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  const firstDeliveryAt = async () => (await storedGitHubApp(pg.db))?.firstDeliveryAt ?? null;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 3);
    await saveGitHubApp(pg.db, keys, APP, { clientSecret: "c", webhookSecret: SECRET, privateKey: "k" });
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  test("the first delivery stamps the App, later ones leave it, and retention pruning every delivery does not undo it", async () => {
    expect(await firstDeliveryAt()).toBeNull();
    await recordDelivery(pg.db, push(), new Date());
    const first = await firstDeliveryAt();
    expect(first).toBeInstanceOf(Date);
    await recordDelivery(pg.db, push(), new Date());
    expect(await firstDeliveryAt(), "a later delivery keeps the first stamp").toEqual(first);

    expect(await pruneDeliveries(pg.db, new Date(Date.now() + 60_000), 100)).toBe(2);
    expect(await recentDeliveries(pg.db, "github")).toEqual([]);
    expect(await firstDeliveryAt(), "the stamp outlives the pruned delivery events").toEqual(first);
  });

  test("Reset webhook, accepted or refused, keeps the stamp", async () => {
    const first = await firstDeliveryAt();
    expect(first).not.toBeNull();
    await expect(rotateWebhookSecret(pg.db, keys, "refused", () => Promise.reject(new Error("GitHub answered 502")))).rejects.toThrow("502");
    await rotateWebhookSecret(pg.db, keys, SECRET, async () => "published");
    expect(await firstDeliveryAt()).toEqual(first);
  });

  test("a recreated App starts without a delivery", async () => {
    await pg.db.delete(githubApp);
    await saveGitHubApp(pg.db, keys, { ...APP, appId: 8 }, { clientSecret: "c", webhookSecret: SECRET, privateKey: "k" });
    expect(await firstDeliveryAt()).toBeNull();
  });
});
