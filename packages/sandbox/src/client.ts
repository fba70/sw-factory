// Adapted from render-examples/software-factory (MIT, © 2026 Render Services, Inc.), app/sandbox/client.ts@21ce196
import { SandboxId, SLICE_CALL_MS, SnapshotId } from "@factory/core";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { hasEnded, type NetworkPolicy, SANDBOX_STATUSES, type SandboxApi, type SandboxStatus, statusOf } from "./api";

export type SandboxSource = { kind: "image" } | { kind: "snapshot"; snapshotId: SnapshotId };

export interface CreateSandbox {
  /** At most 100 letters, digits, hyphens and underscores. Two sandboxes may share a name; their ids differ. */
  name: string;
  source: SandboxSource;
  networkPolicy: NetworkPolicy;
  env?: Record<string, string>;
  timeoutSeconds?: number;
  /** For a job's sandbox: its files survive a stop, its processes do not. */
  persistent?: boolean;
}

const ApiPolicy = z.discriminatedUnion("type", [
  z.object({ type: z.literal("allow-all") }),
  z.object({ type: z.literal("deny-all") }),
  z.object({ type: z.literal("allow-list"), hosts: z.array(z.string()) }),
]);

const SandboxRecord = z
  .object({
    id: SandboxId,
    name: z.string().nullish(),
    status: z.enum(SANDBOX_STATUSES),
    networkPolicy: ApiPolicy,
    createdAt: z.iso.datetime({ offset: true }).nullish().catch(null),
  })
  .transform((s) => ({
    id: s.id,
    name: s.name ?? null,
    status: s.status,
    networkPolicy: s.networkPolicy,
    createdAt: s.createdAt ? new Date(s.createdAt) : null,
  }));
export type SandboxInfo = z.output<typeof SandboxRecord>;

const SandboxList = z.object({ sandboxes: z.array(SandboxRecord), next: z.string().nullable() });
const LIST_PAGE = 100;

const SnapshotRecord = z
  .object({
    id: SnapshotId,
    status: z.enum(["creating", "available", "failed"]),
    sizeBytes: z.number().nullish(),
  })
  .transform((s) => ({ id: s.id, status: s.status, sizeBytes: s.sizeBytes ?? null }));
export type SnapshotInfo = z.output<typeof SnapshotRecord>;

const ExecEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("output"), stream: z.enum(["stdout", "stderr"]), data: z.string() }),
  z.object({ type: z.literal("exit"), exit_code: z.number().int() }),
]);

const Download = z.object({ data: z.instanceof(Uint8Array) });

export interface SandboxTimings {
  pollMs: number;
  bootTimeoutMs: number;
  snapshotTimeoutMs: number;
  execTimeoutMs: number;
  callTimeoutMs: number;
  transferTimeoutMs: number;
}

const DEFAULT_TIMINGS: SandboxTimings = {
  pollMs: 1_000,
  bootTimeoutMs: 5 * 60_000,
  snapshotTimeoutMs: SLICE_CALL_MS,
  execTimeoutMs: SLICE_CALL_MS,
  callTimeoutMs: 60_000,
  transferTimeoutMs: 3 * 60_000,
};

const OUTPUT_TAIL_CHARS = 256 * 1024;
/** The platform kills a command this long after its caller stopped waiting, so no abandoned command runs on. */
const KILL_GRACE_MS = 5_000;
const RATE_LIMITED = [429];
const TRANSIENT = [429, 503];

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type ExecStreamOptions = ExecOptions & { onData: (stream: "stdout" | "stderr", data: string) => void };

export class ExecFailed extends Error {
  constructor(
    readonly sandboxId: SandboxId,
    readonly result: ExecResult,
  ) {
    const output = (result.stderr || result.stdout).trim().slice(-2_000);
    super(`an exec exited ${result.exitCode} in ${sandboxId}${output ? `: ${output}` : ""}`);
    this.name = "ExecFailed";
  }
}

export class CallTimedOut extends Error {
  override readonly name = "CallTimedOut";
}

export class SandboxClient {
  readonly timings: SandboxTimings;

  constructor(
    private readonly api: SandboxApi,
    timings: Partial<SandboxTimings> = {},
  ) {
    this.timings = { ...DEFAULT_TIMINGS, ...timings };
  }

  async create(spec: CreateSandbox): Promise<SandboxInfo> {
    const { source, env, ...rest } = spec;
    const input = { ...rest, ...(source.kind === "snapshot" ? { snapshotId: source.snapshotId } : {}), ...(env && Object.keys(env).length > 0 ? { env } : {}) };
    return SandboxRecord.parse(await this.call(() => this.api.create(input), RATE_LIMITED, this.timings.bootTimeoutMs));
  }

  async get(id: SandboxId): Promise<SandboxInfo> {
    return SandboxRecord.parse(await this.call(() => this.api.get(id), TRANSIENT));
  }

  async listFirstPage(filter: { status?: SandboxStatus[]; name?: string } = {}): Promise<SandboxInfo[]> {
    return (await this.page(filter)).sandboxes;
  }

  async listAll(filter: { status?: SandboxStatus[]; name?: string } = {}): Promise<SandboxInfo[]> {
    const all: SandboxInfo[] = [];
    for (let cursor: string | undefined; ; ) {
      const { sandboxes, next } = await this.page(filter, cursor);
      all.push(...sandboxes);
      if (!next || next === cursor) return all;
      cursor = next;
    }
  }

  private async page(filter: { status?: SandboxStatus[]; name?: string }, cursor?: string) {
    return SandboxList.parse(await this.call(() => this.api.list({ ...filter, limit: LIST_PAGE, ...(cursor ? { cursor } : {}) }), TRANSIENT));
  }

  /** Resumes a suspended sandbox. */
  async waitUntilRunning(id: SandboxId): Promise<SandboxInfo> {
    const until = Date.now() + this.timings.bootTimeoutMs;
    for (;;) {
      const sandbox = await this.get(id);
      if (sandbox.status === "running") return sandbox;
      if (sandbox.status === "errored" || sandbox.status === "terminated") throw new Error(`sandbox ${id} is ${sandbox.status}`);
      if (sandbox.status === "suspended") await this.execOrThrow(id, "true");
      if (Date.now() > until) throw new Error(`sandbox ${id} still ${sandbox.status} after ${this.timings.bootTimeoutMs} ms`);
      await sleep(this.timings.pollMs);
    }
  }

  async execStream(id: SandboxId, command: string, opts: ExecStreamOptions): Promise<number> {
    const timeoutMs = opts.timeoutMs ?? this.timings.execTimeoutMs;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    try {
      const stream = await this.call(() => this.api.exec(id, command, { signal, killAfterMs: timeoutMs + KILL_GRACE_MS }), TRANSIENT, null);
      for await (const raw of stream) {
        const event = ExecEvent.parse(raw);
        if (event.type === "exit") return event.exit_code;
        opts.onData(event.stream, event.data);
      }
    } catch (error) {
      if (timeout.aborted) throw new CallTimedOut(`exec in ${id} timed out after ${timeoutMs} ms`, { cause: error });
      throw error;
    }
    throw new Error(`exec in ${id} ended without an exit event`);
  }

  async exec(id: SandboxId, command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    let stdout = "";
    let stderr = "";
    const exitCode = await this.execStream(id, command, {
      ...opts,
      onData: (stream, data) => {
        if (stream === "stdout") stdout = (stdout + data).slice(-OUTPUT_TAIL_CHARS);
        else stderr = (stderr + data).slice(-OUTPUT_TAIL_CHARS);
      },
    });
    return { exitCode, stdout, stderr };
  }

  async execOrThrow(id: SandboxId, command: string, opts: ExecOptions = {}): Promise<string> {
    const result = await this.exec(id, command, opts);
    if (result.exitCode !== 0) throw new ExecFailed(id, result);
    return result.stdout;
  }

  async writeFile(id: SandboxId, path: string, data: string | Uint8Array): Promise<void> {
    await this.call(() => this.api.upload(id, path, data), TRANSIENT, this.timings.transferTimeoutMs);
  }

  async readFile(id: SandboxId, path: string): Promise<Uint8Array> {
    return Download.parse(await this.call(() => this.api.download(id, path), TRANSIENT, this.timings.transferTimeoutMs)).data;
  }

  /** Takes a snapshot that never expires. The sandbox stops for it. */
  async snapshot(id: SandboxId): Promise<SnapshotInfo> {
    const until = Date.now() + this.timings.snapshotTimeoutMs;
    let snapshot = SnapshotRecord.parse(await this.call(() => this.api.snapshots.create(id), RATE_LIMITED, this.timings.snapshotTimeoutMs));
    while (snapshot.status === "creating") {
      if (Date.now() > until) throw new Error(`snapshot ${snapshot.id} of ${id} still creating after ${this.timings.snapshotTimeoutMs} ms`);
      await sleep(this.timings.pollMs);
      const { id: snapshotId } = snapshot;
      snapshot = SnapshotRecord.parse(await this.call(() => this.api.snapshots.get(snapshotId), TRANSIENT));
    }
    if (snapshot.status === "failed") throw new Error(`snapshot ${snapshot.id} of ${id} failed`);
    return snapshot;
  }

  /** Null only when the platform no longer has the snapshot. Any other failure throws. */
  async getSnapshot(id: SnapshotId): Promise<SnapshotInfo | null> {
    try {
      return SnapshotRecord.parse(await this.call(() => this.api.snapshots.get(id), TRANSIENT));
    } catch (error) {
      if (hasEnded(error)) return null;
      throw error;
    }
  }

  /** Sandboxes created from the snapshot keep running. */
  async deleteSnapshot(id: SnapshotId): Promise<void> {
    await unlessGone(this.call(() => this.api.snapshots.delete(id), TRANSIENT));
  }

  /** Ends every process and keeps the files, so the next exec resumes the sandbox. A sandbox that is not persistent ends for good. */
  async stop(id: SandboxId): Promise<void> {
    await unlessGone(this.call(() => this.api.stop(id), TRANSIENT, this.timings.snapshotTimeoutMs));
  }

  /** The platform stops the sandbox no earlier than `seconds` from now, up to its own limit of 24 h per session. It never shortens the time left. */
  async setTimeout(id: SandboxId, seconds: number): Promise<void> {
    await this.call(() => this.api.setTimeout(id, seconds), TRANSIENT);
  }

  async terminate(id: SandboxId): Promise<void> {
    await unlessGone(this.call(() => this.api.terminate(id), TRANSIENT, this.timings.snapshotTimeoutMs));
  }

  private async call<T>(fn: () => Promise<T>, retryOn: readonly number[], timeoutMs: number | null = this.timings.callTimeoutMs, attempts = 5): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return timeoutMs === null ? await fn() : await withTimeout(fn(), timeoutMs);
      } catch (error) {
        const status = statusOf(error);
        if (attempt >= attempts || status === undefined || !retryOn.includes(status)) throw error;
        await sleep(this.timings.pollMs);
      }
    }
  }
}

export async function withTimeout<T>(pending: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CallTimedOut(`no answer from the platform in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([pending, expired]);
  } finally {
    clearTimeout(timer);
  }
}

async function unlessGone(pending: Promise<void>): Promise<void> {
  try {
    await pending;
  } catch (error) {
    if (!hasEnded(error)) throw error;
  }
}
