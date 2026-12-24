import { ProvisionHash, RecipeHash, RepoFullName, SandboxGroupId, SnapshotId, WarmKey } from "@factory/core";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomBytes } from "node:crypto";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { recipes, warmSnapshots } from "./schema";
import { warmSnapshotOverviews } from "./warm-snapshots";

describeDb("the warm snapshot state /repos and /health share", () => {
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
  const [current, older] = [ProvisionHash.parse(hex()), ProvisionHash.parse(hex())];
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 12, minute));

  test("each overview's state follows the rows, so a never-retired ready snapshot on an older base stays stale behind a newer retired build", async () => {
    const recipeHash = RecipeHash.parse(hex());
    await pg.db.insert(recipes).values({ hash: recipeHash, recipe: {} as never });
    let n = 0;
    const row = (repo: RepoFullName, minute: number, base: ProvisionHash, status: "ready" | "gone" | "building") => {
      n += 1;
      const common = { id: `warm_s${n}` as never, repo, warmKey: WarmKey.parse(hex()), recipeHash, provisionHash: base, mainSha: "a".repeat(40), sandboxGroupId: group, startedAt: at(minute) };
      if (status === "building") return { ...common, status, leaseOwner: "test", heartbeatAt: at(minute) };
      const built = { ...common, status, snapshotId: SnapshotId.parse(`snp-s${n}`), finishedAt: at(minute + 1) };
      return status === "gone" ? { ...built, retiredAt: at(minute + 2) } : built;
    };
    const repos = { stale: "acme/stale", retired: "acme/retired", ready: "acme/ready", building: "acme/building" } as const;
    for (const name of Object.values(repos)) await seedRepo(pg.db, RepoFullName.parse(name));
    const r = (name: string) => RepoFullName.parse(name);
    await pg.db.insert(warmSnapshots).values([
      row(r(repos.stale), 1, older, "ready"),
      row(r(repos.stale), 5, current, "gone"),
      row(r(repos.retired), 1, current, "gone"),
      row(r(repos.retired), 5, older, "gone"),
      row(r(repos.ready), 1, current, "ready"),
      row(r(repos.building), 1, current, "ready"),
      row(r(repos.building), 5, current, "building"),
    ]);

    const states = Object.fromEntries((await warmSnapshotOverviews(pg.db, { provisionHash: current, sandboxGroupId: group })).map((o) => [o.repo, o.state]));
    expect(states).toEqual({ [repos.stale]: "stale", [repos.retired]: "none", [repos.ready]: "ready", [repos.building]: "building" });
  });
});
