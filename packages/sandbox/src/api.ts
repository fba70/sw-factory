export const SANDBOX_STATUSES = ["creating", "running", "suspending", "suspended", "resuming", "errored", "terminated"] as const;
export type SandboxStatus = (typeof SANDBOX_STATUSES)[number];

/** `headers` are set on requests to their host by the platform's firewall, outside the sandbox: code inside never sees them, and no read returns them. */
export type NetworkPolicy =
  | { type: "allow-all" }
  | { type: "deny-all" }
  | { type: "allow-list"; hosts: readonly string[]; headers?: Readonly<Record<string, Readonly<Record<string, string>>>> };

export interface SandboxCreateInput {
  name: string;
  /** Starts from this snapshot instead of the agent image. */
  snapshotId?: string;
  networkPolicy: NetworkPolicy;
  env?: Record<string, string>;
  timeoutSeconds?: number;
  /** Keeps the files when the sandbox stops, so the next exec resumes it. Processes never survive a stop. */
  persistent?: boolean;
}

export interface SandboxExecOptions {
  /** Ends the wait. The command itself goes on until it exits or `killAfterMs` passes. */
  signal?: AbortSignal | undefined;
  /** The platform kills the command after this long, whether or not anyone still waits for it. */
  killAfterMs?: number;
}

export interface SandboxApi {
  create(input: SandboxCreateInput): Promise<unknown>;
  get(sandboxId: string): Promise<unknown>;
  /** A page can hold fewer matches than `limit` and still have a `next`. */
  list(input: { status?: SandboxStatus[]; name?: string; limit?: number; cursor?: string }): Promise<{ sandboxes: readonly unknown[]; next: string | null }>;
  exec(sandboxId: string, command: string, options?: SandboxExecOptions): Promise<AsyncIterable<unknown>>;
  upload(sandboxId: string, path: string, data: string | Uint8Array): Promise<void>;
  download(sandboxId: string, path: string): Promise<unknown>;
  stop(sandboxId: string): Promise<void>;
  setTimeout(sandboxId: string, seconds: number): Promise<void>;
  terminate(sandboxId: string): Promise<void>;
  snapshots: {
    create(sandboxId: string): Promise<unknown>;
    get(snapshotId: string): Promise<unknown>;
    /** Sandboxes created from the snapshot keep running. */
    delete(snapshotId: string): Promise<void>;
  };
}

export function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("statusCode" in error)) return undefined;
  return typeof error.statusCode === "number" ? error.statusCode : undefined;
}

export function hasEnded(error: unknown): boolean {
  const status = statusOf(error);
  if (status === 404 || status === 410) return true;
  const ended = typeof error === "object" && error !== null && "sandboxStatus" in error ? error.sandboxStatus : undefined;
  return ended === "terminated" || ended === "errored";
}
