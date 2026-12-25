import { SANDBOX_BILLING } from "@factory/core";
import type { NetworkPolicy as SdkPolicy, Sandbox, Session, Snapshot } from "@vercel/sandbox";
import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { hasEnded, type NetworkPolicy, type SandboxApi, type SandboxExecOptions, type SandboxStatus, statusOf } from "./api";
import { AGENT_IMAGE_ENV } from "./image";

/** The part of `@vercel/sandbox` this adapter uses, passed in so a test can fake it. */
export interface VercelSdk {
  Sandbox: Pick<typeof Sandbox, "create" | "get" | "list">;
  Snapshot: Pick<typeof Snapshot, "get">;
}

export interface VercelSandboxOptions {
  sdk: VercelSdk;
  /** Empty in a deployment, where the SDK finds the OIDC token itself. */
  credentials: { token: string; teamId: string; projectId: string } | Record<string, never>;
  image: string | null;
  retryMs?: number;
}

/** The image's WORKDIR, which only the platform's own user can read. The agent's user cannot. */
const STAGING_DIR = "/vercel/sandbox";
/** Holds the name the factory gave the sandbox. The platform's name has a random suffix, because it must be unique. */
const NAME_TAG = "factory-name";
const NAME = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_TIMEOUT_MS = 24 * 3_600_000;
const DEFAULT_TIMEOUT_MS = 3_600_000;
const LIST_MAX = 50;
const RESUME_TRIES = 60;
const NO_FILE = 44;

type Listed = Awaited<ReturnType<typeof Sandbox.list>>["sandboxes"][number];
type ExecEvent = { type: "output"; stream: "stdout" | "stderr"; data: string } | { type: "exit"; exit_code: number };

export class PlatformError extends Error {
  override readonly name = "PlatformError";
  constructor(
    message: string,
    readonly statusCode: number | undefined,
    readonly code: string | null = null,
    cause?: unknown,
    readonly sandboxStatus?: SandboxStatus,
  ) {
    super(message, { cause });
  }
}

/** A session the platform aborted took no snapshot, so what it held is lost. */
export function statusFrom(status: Sandbox["status"], persistent: boolean): SandboxStatus {
  switch (status) {
    case "pending":
      return "creating";
    case "running":
      return "running";
    case "stopping":
    case "snapshotting":
      return persistent ? "suspending" : "terminated";
    case "stopped":
      return persistent ? "suspended" : "terminated";
    case "failed":
    case "aborted":
      return "errored";
  }
}

export function toSdkPolicy(policy: NetworkPolicy): SdkPolicy {
  if (policy.type !== "allow-list") return policy.type;
  const headers = policy.headers ?? {};
  const unlisted = Object.keys(headers).filter((host) => !policy.hosts.includes(host));
  if (unlisted.length > 0) throw new Error(`the network policy adds headers for ${unlisted.join(", ")}, which it does not allow`);
  return { allow: Object.fromEntries(policy.hosts.map((host) => [host, headers[host] ? [{ transform: [{ headers: { ...headers[host] } }] }] : []])) };
}

function fromSdkPolicy(policy: SdkPolicy | undefined): NetworkPolicy {
  if (policy === undefined || policy === "allow-all") return { type: "allow-all" };
  if (policy === "deny-all") return { type: "deny-all" };
  const allow = policy.allow ?? [];
  return { type: "allow-list", hosts: Array.isArray(allow) ? allow : Object.keys(allow) };
}

function fromListedPolicy(policy: Listed["networkPolicy"]): NetworkPolicy {
  if (!policy || policy.mode !== "custom") return { type: policy?.mode ?? "allow-all" };
  return { type: "allow-list", hosts: [...new Set([...(policy.allowedDomains ?? []), ...(policy.injectionRules ?? []).map((rule) => rule.domain)])] };
}

const viewOf = (s: Sandbox) => ({
  id: s.name,
  name: s.tags?.[NAME_TAG] ?? null,
  status: statusFrom(s.status, s.persistent),
  networkPolicy: fromSdkPolicy(s.networkPolicy),
  createdAt: s.createdAt.toISOString(),
});

const listedView = (s: Listed) => ({
  id: s.name,
  name: s.tags?.[NAME_TAG] ?? null,
  status: statusFrom(s.status, s.persistent),
  networkPolicy: fromListedPolicy(s.networkPolicy),
  createdAt: new Date(s.createdAt).toISOString(),
});

const snapshotView = (s: Pick<Snapshot, "snapshotId" | "status" | "sizeBytes">) => ({ id: s.snapshotId, status: s.status === "created" ? "available" : "failed", sizeBytes: s.sizeBytes });

const field = (value: unknown, key: string): unknown => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined);

/** Gives an SDK error the `statusCode` the client reads. An error that is not the platform's answer, such as an abort, passes through. */
export function platformError(error: unknown, image: string | null = null): unknown {
  if (error instanceof PlatformError) return error;
  const status = field(field(error, "response"), "status");
  if (typeof status !== "number") return error;
  const rawCode = field(field(field(error, "json"), "error"), "code");
  const code = typeof rawCode === "string" ? rawCode : null;
  if (code === "image_not_ready") return new PlatformError(`the agent image ${image} is not ready yet; wait until its repository shows Ready in Vercel Container Registry, then try again`, status, code, error);
  const text = error instanceof Error && error.message ? error.message : `the platform answered ${status}`;
  return new PlatformError(code ? `${text} (${code})` : text, code === "snapshot_not_found" ? 404 : status, code, error);
}

const gone = (id: string, status: SandboxStatus) => new PlatformError(`sandbox ${id} is ${status}`, 410, null, undefined, status);

/** The platform refused the call because the session is not running, or not any more. */
const sessionOver = (error: unknown): boolean =>
  error instanceof PlatformError &&
  error.sandboxStatus === undefined &&
  (error.statusCode === 410 || (error.statusCode === 422 && (error.code === "sandbox_stopping" || error.code === "sandbox_snapshotting")));

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export function vercelSandboxApi({ sdk, credentials, image, retryMs = 1_000 }: VercelSandboxOptions): SandboxApi {
  async function asPlatform<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw platformError(error, image);
    }
  }

  const find = (id: string, { resume = false, signal }: { resume?: boolean; signal?: AbortSignal | undefined } = {}) =>
    asPlatform(() => sdk.Sandbox.get({ ...credentials, name: id, resume, ...(signal ? { signal } : {}) }));

  /**
   * Runs `use` on the running session, and resumes a persistent sandbox that stopped. It works on the session because the
   * SDK's own sandbox calls resume any sandbox, and one that is not persistent would come back empty.
   */
  async function onSession<T>(id: string, use: (session: Session, sandbox: Sandbox) => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let sandbox = await find(id, { signal });
      const status = statusFrom(sandbox.status, sandbox.persistent);
      if (status === "terminated" || status === "errored") throw gone(id, status);
      try {
        if (status !== "running" && status !== "creating") sandbox = await find(id, { resume: true, signal });
        const current = sandbox;
        return await asPlatform(() => use(current.currentSession(), current));
      } catch (error) {
        if (!sessionOver(error) || attempt >= RESUME_TRIES) throw error;
      }
      await sleep(retryMs, undefined, { signal });
    }
  }

  async function exec(id: string, command: string, { signal, killAfterMs }: SandboxExecOptions = {}): Promise<AsyncIterable<ExecEvent>> {
    const unread = new AbortController();
    const until = signal ? AbortSignal.any([signal, unread.signal]) : unread.signal;
    const queue: (ExecEvent | { type: "error"; error: unknown })[] = [];
    let wake = () => {};
    const push = (event: (typeof queue)[number]) => {
      queue.push(event);
      wake();
    };
    const sink = (stream: "stdout" | "stderr") =>
      new Writable({
        decodeStrings: false,
        write(data: string | Buffer, _encoding, next) {
          push({ type: "output", stream, data: String(data) });
          next();
        },
      });

    const start = (session: Session, sandbox: Sandbox) =>
      new Promise<void>((started, refused) => {
        let running = false;
        const onStart = () => {
          running = true;
          started();
        };
        const params = { cmd: "bash", args: ["-c", command], cwd: "/", sudo: true, stdout: sink("stdout"), stderr: sink("stderr"), signal: until, onStart };
        session.runCommand(killAfterMs === undefined ? params : { ...params, timeoutMs: killAfterMs }).then(
          ({ exitCode }) => {
            push({ type: "exit", exit_code: exitCode });
            started();
          },
          (error: unknown) => {
            if (!running) return refused(error);
            const known = platformError(error);
            // The command had started, so nothing may run it again: the caller learns that it was cut off.
            const cut = sessionOver(known) || field(error, "name") === "StreamError";
            const [status, now] = sandbox.persistent ? ([409, "suspended"] as const) : ([410, "terminated"] as const);
            push({ type: "error", error: cut ? new PlatformError(`sandbox ${id} stopped while a command ran`, status, null, error, now) : known });
          },
        );
      });
    await onSession(id, start, signal);

    async function* events(): AsyncGenerator<ExecEvent> {
      try {
        for (;;) {
          const event = queue.shift();
          if (!event) await new Promise<void>((resolve) => (wake = resolve));
          else if (event.type === "error") throw event.error;
          else {
            yield event;
            if (event.type === "exit") return;
          }
        }
      } finally {
        unread.abort();
      }
    }
    return events();
  }

  async function run(id: string, command: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const output = { stdout: [] as string[], stderr: [] as string[] };
    for await (const event of await exec(id, command)) {
      if (event.type === "exit") return { exitCode: event.exit_code, stdout: output.stdout.join(""), stderr: output.stderr.join("") };
      output[event.stream].push(event.data);
    }
    throw new Error(`exec in ${id} ended without an exit event`);
  }

  return {
    async create({ name, snapshotId, networkPolicy, env, timeoutSeconds, persistent = false }) {
      if (!NAME.test(name)) throw new Error(`${JSON.stringify(name)} is not a sandbox name`);
      if (!snapshotId && !image) throw new Error(`${AGENT_IMAGE_ENV} is not set, so no sandbox can start; set it to the agent image`);
      const id = `${name}-${randomBytes(8).toString("hex")}`;
      const settings = {
        ...credentials,
        name: id,
        networkPolicy: toSdkPolicy(networkPolicy),
        ...(env ? { env } : {}),
        timeout: Math.min(timeoutSeconds === undefined ? DEFAULT_TIMEOUT_MS : timeoutSeconds * 1_000, MAX_TIMEOUT_MS),
        resources: { vcpus: SANDBOX_BILLING.vcpus },
        tags: { [NAME_TAG]: name },
        persistent,
        ...(persistent ? { snapshotExpiration: 0, keepLastSnapshots: { count: 1, expiration: 0 } } : {}),
      };
      try {
        return viewOf(await asPlatform(() => sdk.Sandbox.create(snapshotId ? { ...settings, source: { type: "snapshot", snapshotId } } : { ...settings, image: image! })));
      } catch (error) {
        const status = statusOf(error);
        if (status === undefined || status === 404 || status === 429 || (error as PlatformError).code === "image_not_ready") throw error;
        // The SDK sends a create again when its answer is lost, and the platform refuses the repeated name. Only this call knows the name, so a sandbox that has it is this one.
        const made = await find(id).catch(() => null);
        if (!made) throw error;
        return viewOf(made);
      }
    },

    get: async (id) => viewOf(await find(id)),

    async list({ status, name, limit = LIST_MAX, cursor }) {
      const page = await asPlatform(() =>
        sdk.Sandbox.list({ ...credentials, limit: Math.min(limit, LIST_MAX), ...(cursor ? { cursor } : {}), ...(name === undefined ? {} : { namePrefix: `${name}-`, sortBy: "name" }) }),
      );
      const sandboxes = page.sandboxes.map(listedView).filter((s) => (!status || status.includes(s.status)) && (name === undefined || s.name === name));
      return { sandboxes, next: page.pagination.next };
    },

    exec,

    async upload(id, path, data) {
      const staged = `${STAGING_DIR}/.upload-${randomBytes(8).toString("hex")}`;
      const content = typeof data === "string" ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      await onSession(id, (session) => session.writeFiles([{ path: staged, content, mode: 0o600 }]));
      const [from, to] = [quoted(staged), quoted(path)];
      const moved = await run(id, `chown 0:0 ${from} && chmod 0644 ${from} && mv -fT ${from} ${to} || { rm -f ${from}; exit 1; }`);
      if (moved.exitCode !== 0) throw new Error(`could not write ${path} in ${id}: ${moved.stderr.trim().slice(-500)}`);
    },

    async download(id, path) {
      const file = quoted(path);
      const read = await run(id, `[ -f ${file} ] || exit ${NO_FILE}; stat -Lc %s ${file} && base64 -w0 ${file}`);
      if (read.exitCode === NO_FILE) throw new PlatformError(`${path} not found in ${id}`, 404);
      if (read.exitCode !== 0) throw new Error(`could not read ${path} in ${id}: ${read.stderr.trim().slice(-500)}`);
      const [size = "", encoded = ""] = read.stdout.split("\n");
      const data = Buffer.from(encoded, "base64");
      // A log can grow while it is read, so only a short read is wrong.
      if (data.byteLength < Number(size)) throw new Error(`read ${data.byteLength} of ${size} bytes of ${path} in ${id}`);
      return { data: new Uint8Array(data) };
    },

    async stop(id) {
      const sandbox = await find(id);
      const status = statusFrom(sandbox.status, sandbox.persistent);
      if (status !== "running" && status !== "creating") return;
      await asPlatform(() => sandbox.stop()).catch((error: unknown) => {
        if (!sessionOver(error)) throw error;
      });
    },

    async setTimeout(id, seconds) {
      const sandbox = await find(id);
      const wanted = Math.min(seconds * 1_000, MAX_TIMEOUT_MS);
      const status = statusFrom(sandbox.status, sandbox.persistent);
      if (status === "terminated" || status === "errored") throw gone(id, status);
      if (status !== "running" && status !== "creating") return asPlatform(() => sandbox.update({ timeout: wanted }));
      const session = sandbox.currentSession();
      const left = sandbox.expiresAt ? sandbox.expiresAt.getTime() - Date.now() : 0;
      const more = Math.min(wanted - left, MAX_TIMEOUT_MS - session.timeout);
      if (more > 0) await asPlatform(() => session.extendTimeout(Math.ceil(more)));
    },

    async terminate(id) {
      const sandbox = await find(id);
      // A warm builder is not persistent, and its snapshot must outlive it.
      await asPlatform(() => sandbox.delete({ deleteOrphanSnapshots: sandbox.persistent }));
    },

    snapshots: {
      create: (id) => onSession(id, async (session) => snapshotView(await session.snapshot({ expiration: 0 }))),
      async get(snapshotId) {
        const snapshot = await asPlatform(() => sdk.Snapshot.get({ ...credentials, snapshotId }));
        if (snapshot.status === "deleted") throw new PlatformError(`snapshot ${snapshotId} is deleted`, 404);
        return snapshotView(snapshot);
      },
      async delete(snapshotId) {
        const snapshot = await asPlatform(() => sdk.Snapshot.get({ ...credentials, snapshotId })).catch((error: unknown) => {
          if (hasEnded(error)) return null;
          throw error;
        });
        if (snapshot && snapshot.status !== "deleted") await asPlatform(() => snapshot.delete());
      },
    },
  };
}
