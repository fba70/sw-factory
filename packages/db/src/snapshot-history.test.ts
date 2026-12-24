import { ProvisionHash, RecipeHash, RepoFullName, SandboxGroupId, SnapshotId, WarmKey } from "@factory/core";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomBytes } from "node:crypto";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { baseSnapshots, recipes, warmSnapshots } from "./schema";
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
  const group = SandboxGroupId.parse("sbg-dc2crkm7bikc73899050");
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 12, minute));
  const settled = (minute: number, status: "ready" | "failed") =>
    status === "ready" ? { status, snapshotId: SnapshotId.parse(`snp-h${minute}`), startedAt: at(minute), finishedAt: at(minute + 1) } : { status, error: `boom ${minute}`, startedAt: at(minute), finishedAt: at(minute + 1) };

  test("each image keeps its newest builds oldest first, and a disabled repo's builds are left out", async () => {
    const provisionHash = ProvisionHash.parse(hex());
    await pg.db.insert(baseSnapshots).values([1, 2, 3, 4].map((minute) => ({ id: `base_h${minute}` as never, provisionHash, sandboxGroupId: group, ...settled(minute, minute === 2 ? "failed" : "ready") })));
    const recipeHash = RecipeHash.parse(hex());
    await pg.db.insert(recipes).values({ hash: recipeHash, recipe: {} as never });
    const [web, api] = [RepoFullName.parse("acme/web"), RepoFullName.parse("acme/api")];
    for (const repo of [web, api]) await seedRepo(pg.db, repo);
    const warm = (repo: RepoFullName, minute: number, status: "ready" | "failed") => ({ id: `warm_${repo.replace("/", "-")}-${minute}` as never, repo, warmKey: WarmKey.parse(hex()), recipeHash, provisionHash, mainSha: "a".repeat(40), sandboxGroupId: group, ...settled(minute, status) });
    await pg.db.insert(warmSnapshots).values([warm(web, 5, "failed"), warm(web, 7, "ready"), warm(api, 6, "ready")]);
    await disableRepos(pg.db, [api]);

    const history = await snapshotHistory(pg.db, 3);
    expect(history.base.map((b) => [b.id, b.status]), "the newest three, oldest first").toEqual([["base_h2", "failed"], ["base_h3", "ready"], ["base_h4", "ready"]]);
    expect(history.base[0]).toMatchObject({ startedAt: at(2), finishedAt: at(3), error: "boom 2" });
    expect(history.warm).toEqual([{ repo: web, builds: [expect.objectContaining({ status: "failed", error: "boom 5" }), expect.objectContaining({ status: "ready", error: null })] }]);
  });
});
