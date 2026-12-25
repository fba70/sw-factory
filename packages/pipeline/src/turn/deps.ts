import { SLICE_BUDGET_MS } from "@factory/core";
import type { ConnectionMethod, LoginProviderId, ProviderId, ProvisionHash, RepoFullName, SliceClock, TaskStarter, TurnOutcome } from "@factory/core";
import type { ConnectionSecret, Db, RepoSecret } from "@factory/db";
import type { DriverHostOptions } from "@factory/driver/host";
import type { NetworkPolicy, SandboxClient } from "@factory/sandbox";
import type { CrashHook } from "./crash";

export interface TurnTimings {
  segmentMs: number;
  reattachDelayMs: (n: number) => number;
  batchLines: number;
  batchMs: number;
  /** How long the recipe's setup may run in the sandbox, from its first launch: a retried task does not restart it. */
  setupMs: number;
}

export const TURN_TIMINGS: TurnTimings = {
  segmentMs: SLICE_BUDGET_MS,
  reattachDelayMs: (n) => Math.min(1_000 * 2 ** (n - 1), 30_000),
  batchLines: 50,
  batchMs: 250,
  setupMs: 20 * 60_000,
};

export type GitHubBlock = Extract<TurnOutcome, "failed_no_github_app" | "failed_github_not_installed">;

export type RepoAccess = { kind: "granted" } | { kind: "blocked"; outcome: GitHubBlock };

export interface CloneCredential {
  cloneUrl: string;
  token: string;
  revoke(): Promise<void>;
}

export type WorkspaceSource =
  | { mode: "clone"; access: (repo: RepoFullName) => Promise<RepoAccess>; mint: (repo: RepoFullName) => Promise<CloneCredential> }
  | { mode: "scratch" };

export interface ConnectionStore {
  method(provider: ProviderId): Promise<ConnectionMethod | null>;
  open(provider: ProviderId): Promise<{ secret: ConnectionSecret; updatedAt: Date } | null>;
  writeBack(provider: LoginProviderId, authFile: string, readAt: Date): Promise<"written" | "stale">;
}

export interface TurnDeps {
  db: Db;
  sandboxes: SandboxClient;
  provisionHash: ProvisionHash;
  tasks: TaskStarter;
  maxRunning: number;
  networkPolicy: NetworkPolicy;
  sandboxEnv: Record<string, string>;
  /** The AI Gateway key, for a harness with no saved connection. It reaches only the firewall of the sandbox. */
  gateway: { key: string | null };
  connections: ConnectionStore;
  /** The repo's saved secrets, unsealed. Only the setup step reads them. */
  repoSecrets: (repo: RepoFullName) => Promise<RepoSecret[]>;
  driver: DriverHostOptions;
  workspace: { rootInSandbox: string; user: string | null };
  source: WorkspaceSource;
  crash: CrashHook;
  slice: SliceClock;
  clock: () => Date;
  timings: TurnTimings;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}
