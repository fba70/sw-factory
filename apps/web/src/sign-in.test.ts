import { migrate } from "@factory/db/migrate";
import { createDatabase, type Database, withinLimits } from "@factory/db";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { setTimeout as sleep } from "node:timers/promises";
import { gitHubNotice, oauthAppUrls } from "./github-link";
import { clientKey } from "./sign-in";

test.each([
  [{ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }, "203.0.113.7"],
  [{ "x-real-ip": "203.0.113.8" }, "203.0.113.8"],
  [{ "x-forwarded-for": "2001:db8:1:2:aaaa::1" }, "2001:db8:1:2::/64"],
  [{ "x-forwarded-for": "2001:0db8:0001:0002:ffff:0:0:9" }, "2001:db8:1:2::/64"],
  [{ "x-forwarded-for": "2001:db8::1" }, "2001:db8:0:0::/64"],
  [{}, "unknown"],
])("clientKey of %j is %p", (headers, key) => {
  expect(clientKey(new Headers(headers as Record<string, string>))).toBe(key);
});

test("the account page explains how a GitHub connection ended", () => {
  expect(gitHubNotice({})).toBeNull();
  expect(gitHubNotice({ github: "connected" })).toBe("Your GitHub account is connected.");
  expect(gitHubNotice({ github: "failed", error: "account_already_linked_to_different_user" })).toContain("another factory user");
  expect(gitHubNotice({ github: "failed", error: "constructor" })).toBe("GitHub did not confirm your account. Try again.");
  expect(oauthAppUrls("https://factory.example/")).toEqual({ homepage: "https://factory.example", callback: "https://factory.example/api/auth/callback/github" });
});

describeDb("withinLimits on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 6);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  test("counts exactly under concurrent use, per key, and starts again after the window", async () => {
    const use = (key: string, windowMs = 60_000) => withinLimits(pg.db, [{ key, max: 3, windowMs }]);
    expect((await Promise.all(Array.from({ length: 8 }, () => use("a")))).filter(Boolean)).toHaveLength(3);
    expect(await use("b")).toBe(true);
    for (let i = 0; i < 3; i++) expect(await use("c", 1_500)).toBe(true);
    expect(await use("c", 1_500)).toBe(false);
    await sleep(1_600);
    expect(await use("c", 1_500)).toBe(true);
  });
});
