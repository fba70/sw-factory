import { ProvisionHash, RecipeHash, RepoFullName, SnapshotId, WarmKey } from "@factory/core";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomBytes } from "node:crypto";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { recipes, warmSnapshots } from "./schema";
import { disableRepos, seedRepo } from "./repos";
import { snapshotHistory } from "./snapshot-history";

describeDb("snapshot build history on Postgres", () => {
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

  const hex = () => randomBytes(32).toString("hex");
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 12, minute));
  const settled = (minute: number, status: "ready" | "failed") =>
    status === "ready" ? { status, snapshotId: SnapshotId.parse(`snp-h${minute}`), startedAt: at(minute), finishedAt: at(minute + 1) } : { status, error: `boom ${minute}`, startedAt: at(minute), finishedAt: at(minute + 1) };

  test("each repo keeps its newest builds oldest first, and a disabled repo's builds are left out", async () => {
    const provisionHash = ProvisionHash.parse(hex());
    const recipeHash = RecipeHash.parse(hex());
    await pg.db.insert(recipes).values({ hash: recipeHash, recipe: {} as never });
    const [web, api] = [RepoFullName.parse("acme/web"), RepoFullName.parse("acme/api")];
    for (const repo of [web, api]) await seedRepo(pg.db, repo);
    const warm = (repo: RepoFullName, minute: number, status: "ready" | "failed") => ({ id: `warm_${repo.replace("/", "-")}-${minute}` as never, repo, warmKey: WarmKey.parse(hex()), recipeHash, provisionHash, mainSha: "a".repeat(40), ...settled(minute, status) });
    await pg.db.insert(warmSnapshots).values([warm(web, 3, "ready"), warm(web, 5, "failed"), warm(web, 7, "ready"), warm(api, 6, "ready")]);
    await disableRepos(pg.db, [api]);

    const history = await snapshotHistory(pg.db, 2);
    expect(history, "the newest two, oldest first").toEqual([{ repo: web, builds: [expect.objectContaining({ status: "failed", startedAt: at(5), finishedAt: at(6), error: "boom 5" }), expect.objectContaining({ status: "ready", error: null })] }]);
  });
});
