import { describe, expect, test } from "@factory/testing/test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import type { NetworkPolicy } from "./api";
import { SandboxClient } from "./client";
import { platformError, statusFrom, toSdkPolicy, vercelSandboxApi, type VercelSdk } from "./vercel";

type Status = Parameters<typeof statusFrom>[0];
type Run = { cmd: string; args: string[]; cwd: string; sudo: boolean; timeoutMs?: number; signal: AbortSignal; stdout: Writable; stderr: Writable; onStart: () => void };

interface Box {
  name: string;
  status: Status;
  persistent: boolean;
  input: Record<string, unknown>;
  tags?: Record<string, string>;
  createdAt: Date;
  expiresAt: Date;
  sessionTimeout: number;
}

const apiError = (status: number, code?: string, message = "refused") => Object.assign(new Error(message), { response: { status }, ...(code ? { json: { error: { code, message } } } : {}) });
const HOUR = 3_600_000;
const allowAll = { type: "allow-all" } as const;

function fakeSdk() {
  const boxes = new Map<string, Box>();
  const snapshots = new Map<string, { status: "created" | "failed" | "deleted"; sizeBytes: number }>();
  const log: string[] = [];
  const calls: { get: Record<string, unknown>[]; list: Record<string, unknown>[]; runs: Run[]; deletes: unknown[]; snapshotInputs: unknown[]; writes: { path: string; mode?: number }[] } = { get: [], list: [], runs: [], deletes: [], snapshotInputs: [], writes: [] };
  const hooks = {
    create: (_input: Record<string, unknown>): void => {},
    created: (_box: Box): void => {},
    afterGet: (_box: Box): void => {},
    run: async (run: Run): Promise<{ exitCode: number }> => (run.onStart(), { exitCode: 0 }),
    stop: (): void => {},
  };
  const session = (box: Box) => ({
    timeout: box.sessionTimeout,
    async runCommand(run: Run) {
      if (box.status !== "running") throw apiError(box.status === "stopping" ? 422 : 410, box.status === "stopping" ? "sandbox_stopping" : "sandbox_stopped");
      calls.runs.push(run);
      return hooks.run(run);
    },
    async writeFiles(files: { path: string; mode?: number }[]) {
      calls.writes.push(...files);
    },
    async extendTimeout(ms: number) {
      log.push(`extend ${ms}`);
    },
    async snapshot(input: unknown) {
      calls.snapshotInputs.push(input);
      snapshots.set("snap_1", { status: "created", sizeBytes: 7 });
      box.status = "stopped";
      return { snapshotId: "snap_1", status: "created", sizeBytes: 7 };
    },
  });
  const view = (box: Box) => ({
    ...box,
    networkPolicy: box.input.networkPolicy,
    currentSession: () => session(box),
    async stop() {
      hooks.stop();
      log.push(`stop ${box.name}`);
      box.status = "stopped";
    },
    async update(input: unknown) {
      log.push(`update ${JSON.stringify(input)}`);
    },
    async delete(input: unknown) {
      calls.deletes.push(input);
      boxes.delete(box.name);
    },
  });
  const sdk = {
    Sandbox: {
      async create(input: Record<string, unknown>) {
        hooks.create(input);
        const box: Box = { name: String(input.name), status: "running", persistent: Boolean(input.persistent), input, tags: input.tags as Record<string, string>, createdAt: new Date(0), expiresAt: new Date(Date.now() + Number(input.timeout)), sessionTimeout: Number(input.timeout) };
        boxes.set(box.name, box);
        hooks.created(box);
        return view(box);
      },
      async get(input: Record<string, unknown>) {
        calls.get.push(input);
        const box = boxes.get(String(input.name));
        if (!box) throw apiError(404, "not_found");
        if (input.resume && box.status === "stopped") {
          log.push(`resume ${box.name}`);
          box.status = "running";
        }
        const seen = view(box);
        hooks.afterGet(box);
        return seen;
      },
      async list(input: Record<string, unknown>) {
        calls.list.push(input);
        const sandboxes = [...boxes.values()]
          .filter((box) => !input.namePrefix || box.name.startsWith(String(input.namePrefix)))
          .map((box) => ({ name: box.name, status: box.status, persistent: box.persistent, tags: box.tags, createdAt: 0, networkPolicy: { mode: "custom", allowedDomains: ["b.test"], injectionRules: [{ domain: "a.test" }] } }));
        return { sandboxes, pagination: { next: input.cursor ? null : "next-page" } };
      },
    },
    Snapshot: {
      async get({ snapshotId }: { snapshotId: string }) {
        const snapshot = snapshots.get(snapshotId);
        if (!snapshot) throw apiError(410, "snapshot_not_found");
        return { snapshotId, ...snapshot, delete: async () => void (snapshot.status = "deleted") };
      },
    },
  };
  return { sdk: sdk as unknown as VercelSdk, boxes, snapshots, calls, log, hooks };
}

function setup(credentials: { token: string; teamId: string; projectId: string } | Record<string, never> = {}, image: string | null = "agent:test") {
  const fake = fakeSdk();
  const api = vercelSandboxApi({ sdk: fake.sdk, credentials, image, retryMs: 0 });
  const create = async (persistent = true, networkPolicy: NetworkPolicy = allowAll) => ((await api.create({ name: "job", networkPolicy, persistent })) as { id: string }).id;
  return { ...fake, api, create, client: new SandboxClient(api, { pollMs: 0 }) };
}

const collect = async (events: AsyncIterable<unknown>) => {
  const seen: unknown[] = [];
  for await (const event of events) seen.push(event);
  return seen;
};

describe("create", () => {
  test("a job's sandbox starts from the image, keeps its files, and keeps one snapshot that never expires", async () => {
    const credentials = { token: "t", teamId: "team", projectId: "prj" };
    const { api, boxes } = setup(credentials);
    const made = (await api.create({ name: "fx-job", networkPolicy: allowAll, env: { A: "1" }, timeoutSeconds: 600, persistent: true })) as { id: string; name: string; status: string };
    expect(made).toMatchObject({ name: "fx-job", status: "running" });
    expect(made.id).toMatch(/^fx-job-[0-9a-f]{16}$/);
    expect(boxes.get(made.id)!.input).toEqual({
      ...credentials,
      name: made.id,
      image: "agent:test",
      networkPolicy: "allow-all",
      env: { A: "1" },
      timeout: 600_000,
      resources: { vcpus: 2 },
      tags: { "factory-name": "fx-job" },
      persistent: true,
      snapshotExpiration: 0,
      keepLastSnapshots: { count: 1, expiration: 0 },
    });
  });

  test("a sandbox from a snapshot names no image, and one that is not persistent keeps no snapshots", async () => {
    const { api, boxes } = setup({}, null);
    const { id } = (await api.create({ name: "b", snapshotId: "snap_9", networkPolicy: allowAll })) as { id: string };
    const { input } = boxes.get(id)!;
    expect(input).toMatchObject({ source: { type: "snapshot", snapshotId: "snap_9" }, persistent: false, timeout: HOUR });
    for (const absent of ["image", "keepLastSnapshots", "snapshotExpiration", "env"]) expect(absent in input, absent).toBe(false);
    await expect(api.create({ name: "b", networkPolicy: allowAll })).rejects.toThrow("FACTORY_SANDBOX_IMAGE is not set");
  });

  test("the timeout stops at the platform's 24 hours, and a name the platform would refuse is refused here", async () => {
    const { api, boxes } = setup();
    const { id } = (await api.create({ name: "long", networkPolicy: allowAll, timeoutSeconds: 1_000_000 })) as { id: string };
    expect(boxes.get(id)!.input.timeout).toBe(24 * HOUR);
    for (const name of ["", "a b", "a/b", "x".repeat(101)]) await expect(api.create({ name, networkPolicy: allowAll }), name).rejects.toThrow("is not a sandbox name");
  });

  test("an image that is not ready says so, and a missing snapshot is a 404", async () => {
    const { api, hooks } = setup();
    hooks.create = () => {
      throw apiError(422, "image_not_ready");
    };
    await expect(api.create({ name: "x", networkPolicy: allowAll })).rejects.toThrow("the agent image agent:test is not ready yet");
    hooks.create = () => {
      throw apiError(410, "snapshot_not_found");
    };
    await expect(api.create({ name: "x", snapshotId: "snap_9", networkPolicy: allowAll })).rejects.toMatchObject({ statusCode: 404 });
  });

  test("a create whose answer was lost finds the sandbox it made; a real refusal stays an error", async () => {
    const { api, boxes, hooks } = setup();
    hooks.created = () => {
      throw apiError(409, "name_taken");
    };
    const { id } = (await api.create({ name: "x", networkPolicy: allowAll })) as { id: string };
    expect([...boxes.keys()]).toEqual([id]);
    hooks.create = () => {
      throw apiError(400, "bad_request", "no such vcpu count");
    };
    await expect(api.create({ name: "y", networkPolicy: allowAll })).rejects.toThrow("no such vcpu count (bad_request)");
  });
});

describe("network policy", () => {
  test("hosts map to the allow list, and headers to a transform on their host", () => {
    expect(toSdkPolicy({ type: "deny-all" })).toBe("deny-all");
    expect(toSdkPolicy({ type: "allow-list", hosts: ["a.test", "*.b.test"], headers: { "a.test": { authorization: "Bearer s" } } })).toEqual({
      allow: { "a.test": [{ transform: [{ headers: { authorization: "Bearer s" } }] }], "*.b.test": [] },
    });
    expect(() => toSdkPolicy({ type: "allow-list", hosts: ["a.test"], headers: { "c.test": { x: "1" } } })).toThrow("adds headers for c.test, which it does not allow");
  });

  test("a read gives the hosts and never a header", async () => {
    const { api, create } = setup();
    const id = await create(true, { type: "allow-list", hosts: ["a.test", "b.test"], headers: { "a.test": { authorization: "Bearer s" } } });
    expect(await api.get(id)).toMatchObject({ networkPolicy: { type: "allow-list", hosts: ["a.test", "b.test"] } });
    expect(JSON.stringify([await api.get(id), await api.list({})])).not.toContain("Bearer");
  });
});

test("a session's status reads as the sandbox's, and depends on whether the sandbox is persistent", () => {
  const read = (persistent: boolean) => (["pending", "running", "stopping", "snapshotting", "stopped", "aborted", "failed"] as const).map((status) => statusFrom(status, persistent));
  expect(read(true)).toEqual(["creating", "running", "suspending", "suspending", "suspended", "errored", "errored"]);
  expect(read(false)).toEqual(["creating", "running", "terminated", "terminated", "terminated", "errored", "errored"]);
});

test("list asks by name prefix, keeps exact names and statuses, and names no sandbox of another maker", async () => {
  const { api, boxes, calls, create } = setup();
  const id = await create();
  await api.create({ name: "job-2", networkPolicy: allowAll });
  boxes.set("someone-elses", { ...boxes.get(id)!, name: "someone-elses", tags: {} });

  const named = await api.list({ name: "job", limit: 100 });
  expect(calls.list[0]).toEqual({ limit: 50, namePrefix: "job-", sortBy: "name" });
  expect(named).toMatchObject({ sandboxes: [{ id, name: "job", networkPolicy: { type: "allow-list", hosts: ["b.test", "a.test"] } }], next: "next-page" });
  expect((await api.list({ status: ["suspended"] })).sandboxes).toEqual([]);
  const last = await api.list({ cursor: "next-page" });
  expect(last.next).toBeNull();
  expect((last.sandboxes as { name: string | null }[]).map((s) => s.name)).toEqual(["job", "job-2", null]);
});

describe("exec", () => {
  test("runs bash as root from /, streams both outputs in order, and ends with the exit code", async () => {
    const { api, calls, create, hooks } = setup();
    const id = await create();
    hooks.run = async (run) => {
      run.onStart();
      run.stdout.write("a");
      run.stderr.write("b");
      run.stdout.write("c");
      return { exitCode: 3 };
    };
    expect(await collect(await api.exec(id, "do it", { killAfterMs: 5_000 }))).toEqual([
      { type: "output", stream: "stdout", data: "a" },
      { type: "output", stream: "stderr", data: "b" },
      { type: "output", stream: "stdout", data: "c" },
      { type: "exit", exit_code: 3 },
    ]);
    expect(calls.runs[0]).toMatchObject({ cmd: "bash", args: ["-c", "do it"], cwd: "/", sudo: true, timeoutMs: 5_000 });
  });

  test("a stopped persistent sandbox resumes; one that is not persistent is gone and never resumes", async () => {
    const { api, boxes, create, log } = setup();
    const job = await create();
    boxes.get(job)!.status = "stopped";
    expect(await collect(await api.exec(job, "true"))).toEqual([{ type: "exit", exit_code: 0 }]);
    expect(log).toEqual([`resume ${job}`]);

    const builder = await create(false);
    boxes.get(builder)!.status = "stopped";
    await expect(api.exec(builder, "true")).rejects.toMatchObject({ statusCode: 410, sandboxStatus: "terminated" });
    expect(log).toHaveLength(1);
  });

  test("a sandbox that stops between the read and the command is resumed, and the command runs once", async () => {
    const { api, boxes, calls, create, hooks } = setup();
    const id = await create();
    const states: Status[] = ["stopping", "stopped"];
    hooks.afterGet = (box) => {
      const next = states.shift();
      if (next) box.status = next;
    };
    await collect(await api.exec(id, "once"));
    expect(calls.runs).toHaveLength(1);
    expect(boxes.get(id)!.status).toBe("running");
  });

  test("a stop while a command runs is an error that says so, and nothing runs the command again", async () => {
    for (const [persistent, expected] of [[true, { statusCode: 409, sandboxStatus: "suspended" }], [false, { statusCode: 410, sandboxStatus: "terminated" }]] as const) {
      for (const cause of [apiError(410, "sandbox_stopped"), Object.assign(new Error("cut"), { name: "StreamError" })]) {
        const { api, calls, create, hooks } = setup();
        const id = await create(persistent);
        hooks.run = async (run) => {
          run.onStart();
          run.stdout.write("part");
          throw cause;
        };
        const seen: unknown[] = [];
        const reading = (async () => {
          for await (const event of await api.exec(id, "x")) seen.push(event);
        })();
        await expect(reading).rejects.toMatchObject(expected);
        expect(seen).toEqual([{ type: "output", stream: "stdout", data: "part" }]);
        expect(calls.runs).toHaveLength(1);
      }
    }
  });

  test("the caller's abort and a reader that leaves both end the wait", async () => {
    const { api, calls, create, hooks } = setup();
    const id = await create();
    hooks.run = (run) =>
      new Promise((_, reject) => {
        run.onStart();
        run.stdout.write("x");
        run.signal.addEventListener("abort", () => reject(run.signal.reason), { once: true });
      });
    const caller = new AbortController();
    const reading = collect(await api.exec(id, "sleep", { signal: caller.signal }));
    caller.abort(new Error("enough"));
    await expect(reading).rejects.toThrow("enough");
    for await (const _ of await api.exec(id, "sleep")) break;
    expect(calls.runs[1]!.signal.aborted).toBe(true);
  });

  test("the client reports its own timeout", async () => {
    const { client, create, hooks } = setup();
    const id = await create();
    hooks.run = (run) => new Promise((_, reject) => (run.onStart(), run.signal.addEventListener("abort", () => reject(run.signal.reason), { once: true })));
    await expect(client.exec(id as never, "sleep", { timeoutMs: 20 })).rejects.toThrow("timed out after 20 ms");
  });
});

describe("files", () => {
  /** Runs the adapter's own shell text on this machine, where GNU-only parts have a stand-in. */
  const onThisMachine = (run: Run) => {
    const stat = `stat() { command stat ${process.platform === "darwin" ? '-Lf %z "$3"' : '"$@"'}; }; base64() { command base64 ${process.platform === "darwin" ? '-i "$2"' : '"$@"'}; };`;
    const result = spawnSync("bash", ["-c", `${stat}${run.args[1]}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    run.onStart();
    run.stdout.write(result.stdout);
    run.stderr.write(result.stderr);
    return Promise.resolve({ exitCode: result.status ?? 1 });
  };

  test("a download is exact for binary data and odd names, a missing file is a 404, and a short read is an error", async () => {
    const { api, create, hooks } = setup();
    const id = await create();
    const dir = mkdtempSync(join(tmpdir(), "sf-vercel-"));
    try {
      const path = join(dir, "it's $odd.bin");
      const bytes = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 7) % 256);
      writeFileSync(path, bytes);
      chmodSync(path, 0o600);
      hooks.run = onThisMachine;
      const { data } = (await api.download(id, path)) as { data: Uint8Array };
      expect(Buffer.compare(data, bytes)).toBe(0);
      await expect(api.download(id, join(dir, "none"))).rejects.toMatchObject({ statusCode: 404 });
      hooks.run = async (run) => (run.onStart(), run.stdout.write("10\nYWJj"), { exitCode: 0 });
      await expect(api.download(id, path)).rejects.toThrow("read 3 of 10 bytes");
      expect(existsSync(path) && readFileSync(path).byteLength).toBe(200_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an upload is unreadable for the agent until root has moved it into place", async () => {
    const { api, calls, create, hooks } = setup();
    const id = await create();
    await api.upload(id, "/opt/factory/a'b.json", "secret");
    const [staged] = calls.writes;
    expect(staged).toMatchObject({ content: "secret", mode: 0o600 });
    expect(staged!.path).toMatch(/^\/vercel\/sandbox\/\.upload-[0-9a-f]{16}$/);
    const from = `'${staged!.path}'`;
    expect(calls.runs[0]!.args[1]).toBe(`chown 0:0 ${from} && chmod 0644 ${from} && mv -fT ${from} '/opt/factory/a'\\''b.json' || { rm -f ${from}; exit 1; }`);
    hooks.run = async (run) => (run.onStart(), run.stderr.write("mv: no such directory"), { exitCode: 1 });
    await expect(api.upload(id, "/none/x", new Uint8Array([1]))).rejects.toThrow("mv: no such directory");
  });
});

describe("lifecycle", () => {
  test("stop ends a running sandbox once, and one that is stopped or stopping already is fine", async () => {
    const { api, boxes, create, hooks, log } = setup();
    const id = await create();
    await api.stop(id);
    await api.stop(id);
    expect(log).toEqual([`stop ${id}`]);
    boxes.get(id)!.status = "running";
    hooks.stop = () => {
      throw apiError(422, "sandbox_stopping");
    };
    await api.stop(id);
    hooks.stop = () => {
      throw apiError(500);
    };
    await expect(api.stop(id)).rejects.toMatchObject({ statusCode: 500 });
  });

  test("setTimeout adds only the time that is missing, never shortens, and stays under 24 hours in all", async () => {
    const { api, boxes, create, log } = setup();
    const id = await create();
    const box = boxes.get(id)!;
    const extended = () => Number(log.at(-1)!.split(" ")[1]);
    await api.setTimeout(id, 1_800);
    expect(log).toEqual([]);
    await api.setTimeout(id, 7_200);
    expect(Math.abs(extended() - HOUR)).toBeLessThan(5_000);
    box.sessionTimeout = 23.5 * HOUR;
    await api.setTimeout(id, 7_200);
    expect(extended()).toBe(0.5 * HOUR);
    box.status = "stopped";
    await api.setTimeout(id, 600);
    expect(log.at(-1)).toBe('update {"timeout":600000}');
  });

  test("terminate deletes a job's snapshots with it, and leaves the one a builder made", async () => {
    const { api, boxes, calls, create, client } = setup();
    const [job, builder] = [await create(true), await create(false)];
    expect(await client.snapshot(builder as never)).toEqual({ id: "snap_1", status: "available", sizeBytes: 7 });
    expect(calls.snapshotInputs).toEqual([{ expiration: 0 }]);
    await api.terminate(job);
    await api.terminate(builder);
    expect(calls.deletes).toEqual([{ deleteOrphanSnapshots: true }, { deleteOrphanSnapshots: false }]);
    expect(boxes.size).toBe(0);
    await client.terminate(job as never);
    expect(await client.getSnapshot("snap_1" as never)).toMatchObject({ status: "available" });
  });

  test("a deleted snapshot reads as missing, and deleting it again is fine", async () => {
    const { client, snapshots } = setup();
    snapshots.set("snap_1", { status: "created", sizeBytes: 1 });
    await client.deleteSnapshot("snap_1" as never);
    await client.deleteSnapshot("snap_1" as never);
    await client.deleteSnapshot("snap_never" as never);
    expect(await client.getSnapshot("snap_1" as never)).toBeNull();
    expect(await client.getSnapshot("snap_never" as never)).toBeNull();
  });
});

test("an SDK error gets a status code and the platform's code, and any other error passes through", () => {
  expect(platformError(apiError(429, "rate_limited", "slow down"))).toMatchObject({ statusCode: 429, code: "rate_limited", message: "slow down (rate_limited)" });
  const abort = new DOMException("aborted", "AbortError");
  expect(platformError(abort)).toBe(abort);
});
