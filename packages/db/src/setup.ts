import { baseSnapshotPhase, type SetupFacts } from "@factory/core";
import { newestBaseSnapshotOverview } from "./base-snapshots";
import { listConnections } from "./connections";
import { storedGitHubApp, webhookSecret } from "./github-app";
import type { Queryable } from "./pool";
import { listRepos } from "./repos";
import { keyBackupConfirmedAt } from "./key-backup";
import { sourceConfig } from "./source-connections";
import { gitHubAccountOf } from "./accounts";
import { jobs } from "./schema";
import type { SealingKeys } from "./sealed";

export async function loadSetupFacts(db: Queryable, keys: SealingKeys, serverKey: boolean, userId: string): Promise<SetupFacts> {
  const [app, secret, connections, overview, repos, job, gitHubAccount, linear, slack, keyBackup] = await Promise.all([
    storedGitHubApp(db),
    webhookSecret(db, keys),
    listConnections(db),
    newestBaseSnapshotOverview(db),
    listRepos(db),
    db.select({ id: jobs.id }).from(jobs).limit(1),
    gitHubAccountOf(db, userId),
    sourceConfig(db, "linear"),
    sourceConfig(db, "slack"),
    keyBackupConfirmedAt(db),
  ]);
  return {
    gitHubAccount: gitHubAccount !== null,
    keyBackedUp: keyBackup !== null,
    gitHubApp: app !== null,
    webhookSecret: secret !== null,
    providerConnected: connections.length > 0,
    serverKey,
    baseSnapshot: baseSnapshotPhase(overview?.state ?? null),
    enabledRepo: repos.some((repo) => repo.enabled),
    anyJob: job.length > 0,
    linear: linear?.state ?? "none",
    slack: slack?.state ?? "none",
  };
}
