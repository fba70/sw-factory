import { SnapshotId } from "@factory/core";
import { FakeSandboxApi } from "@factory/testing";
import { expect, test } from "@factory/testing/test";
import { CallTimedOut, ExecFailed, SandboxClient } from "./client";

const setup = () => {
  const api = new FakeSandboxApi();
  return { api, client: new SandboxClient(api, { pollMs: 0 }) };
};
const rateLimited = () => Object.assign(new Error("slow down"), { statusCode: 429 });

test("create sends the allow-list and the source snapshot, and parses the sandbox", async () => {
  const { api, client } = setup();
  const source = await client.create({ name: "src", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  const snapshot = await client.snapshot(source.id);

  const restored = await client.create({
    name: "restored",
    source: { kind: "snapshot", snapshotId: snapshot.id },
    networkPolicy: { type: "allow-list", hosts: ["api.anthropic.com"] },
    env: { IS_SANDBOX: "1" },
  });

  expect(restored).toMatchObject({ name: "restored", networkPolicy: { type: "allow-list", hosts: ["api.anthropic.com"] } });
  const stored = api.sandboxes.get(restored.id);
  expect(stored?.snapshotId).toBe(snapshot.id);
  expect(stored?.networkPolicy).toEqual({ type: "allow-list", hosts: ["api.anthropic.com"] });
  expect(stored?.env).toEqual({ IS_SANDBOX: "1" });
  expect(api.sandboxes.get(source.id)?.snapshotId).toBeNull();
});

test("create leaves out an empty env, so the platform sets its own", async () => {
  const { api, client } = setup();
  const sent: object[] = [];
  const create = api.create.bind(api);
  api.create = (input) => (sent.push(input), create(input));
  await client.create({ name: "no-env", source: { kind: "image" }, networkPolicy: { type: "allow-all" }, env: {} });
  await client.create({ name: "env", source: { kind: "image" }, networkPolicy: { type: "allow-all" }, env: { IS_SANDBOX: "1" } });
  expect(sent.map((input) => "env" in input)).toEqual([false, true]);
});

test("getSnapshot is null only for a 404; other errors surface", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  const snapshot = await client.snapshot(id);
  expect(await client.getSnapshot(snapshot.id)).toMatchObject({ id: snapshot.id, status: "available" });

  api.failNext("snapshots.get", Object.assign(new Error("invalid snapshot ID"), { statusCode: 400 }));
  await expect(client.getSnapshot(snapshot.id)).rejects.toThrow("invalid snapshot ID");

  await client.deleteSnapshot(snapshot.id);
  expect(await client.getSnapshot(snapshot.id)).toBeNull();
});

test("a response that breaks the contract is refused at the boundary", async () => {
  const { api, client } = setup();
  api.create = async () => ({ id: "not a sandbox", status: "running", networkPolicy: { type: "allow-all" } }) as never;
  await expect(client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" } })).rejects.toThrow("expected a sandbox id");
});

test("exec buffers both streams with the exit code, and execOrThrow throws ExecFailed with the output", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "deny-all" } });
  api.onExec = (command) => (command === "false" ? { exitCode: 3, stderr: "boom\n" } : { stdout: "out\n", stderr: "warn\n" });

  expect(await client.exec(id, "true")).toEqual({ exitCode: 0, stdout: "out\n", stderr: "warn\n" });
  expect(await client.execOrThrow(id, "true")).toBe("out\n");
  const failure = await client.execOrThrow(id, "false").catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ExecFailed);
  expect((failure as ExecFailed).result.exitCode).toBe(3);
  expect((failure as ExecFailed).message).toContain("boom");
  api.onExec = () => ({ exitCode: 1 });
  const secret = await client.execOrThrow(id, "token=ghs_secret; false").catch((error: unknown) => error);
  expect((secret as Error).message, "the command text stays out of the error").not.toContain("ghs_secret");
});

test("a platform call that never answers fails as a timeout instead of hanging its caller", async () => {
  const api = new FakeSandboxApi();
  const client = new SandboxClient(api, { pollMs: 0, callTimeoutMs: 50, transferTimeoutMs: 50 });
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  api.get = () => new Promise(() => {});
  api.download = () => new Promise(() => {});
  await expect(client.get(id)).rejects.toBeInstanceOf(CallTimedOut);
  await expect(client.readFile(id, "/x")).rejects.toBeInstanceOf(CallTimedOut);
});

test("execStream hands over chunks in order and resolves with the exit code", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "deny-all" } });
  api.onExec = () => ({ stdout: "a", stderr: "b", exitCode: 7 });
  const seen: string[] = [];
  expect(await client.execStream(id, "x", { onData: (stream, data) => seen.push(`${stream}:${data}`) })).toBe(7);
  expect(seen).toEqual(["stdout:a", "stderr:b"]);
});

test("rate limits are retried and other client errors are not", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  api.failNext("get", rateLimited(), rateLimited());
  expect((await client.get(id)).status).toBe("running");

  api.failNext("get", Object.assign(new Error("bad request"), { statusCode: 400 }));
  await expect(client.get(id)).rejects.toThrow("bad request");
  expect(api.calls.filter((call) => call === "get")).toHaveLength(4);
});

test("terminate succeeds for a sandbox that is already gone, and surfaces other failures", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  await client.terminate(id);
  expect(api.sandboxes.get(id)?.status).toBe("terminated");

  api.failNext("terminate", Object.assign(new Error("gone"), { statusCode: 404 }));
  await client.terminate(id);
  api.failNext("terminate", Object.assign(new Error("server"), { statusCode: 500 }));
  await expect(client.terminate(id)).rejects.toThrow("server");
});

test("waitUntilRunning fails fast on a sandbox that errored", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  const stored = api.sandboxes.get(id);
  if (stored) stored.status = "errored";
  await expect(client.waitUntilRunning(id)).rejects.toThrow(`sandbox ${id} is errored`);
});

test("files round-trip, and snapshot resolves only once the capture is available", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  await client.writeFile(id, "/opt/factory/a.txt", "hi");
  expect(new TextDecoder().decode(await client.readFile(id, "/opt/factory/a.txt"))).toBe("hi");

  const snapshot = await client.snapshot(id);
  expect(snapshot.status).toBe("available");
  expect(SnapshotId.safeParse(snapshot.id).success).toBe(true);
  expect(api.calls).toContain("snapshots.get");
  expect(api.snapshotList[0]).toMatchObject({ sourceSandboxId: id });
});

test("list filters by status and name", async () => {
  const { client } = setup();
  const kept = await client.create({ name: "keep", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  const gone = await client.create({ name: "gone", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  await client.terminate(gone.id);
  expect((await client.listFirstPage({ status: ["running"] })).map((sandbox) => sandbox.id)).toEqual([kept.id]);
  expect((await client.listFirstPage({ name: "gone" })).map((sandbox) => sandbox.id)).toEqual([gone.id]);
});

test("listAll pages through every sandbox past the first page and reads when each was created", async () => {
  const { api, client } = setup();
  for (let i = 0; i < 230; i++) await client.create({ name: `fx-${i}`, source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  const all = await client.listAll({ status: ["running"] });
  expect(all.map((s) => s.name)).toEqual(Array.from({ length: 230 }, (_, i) => `fx-${i}`));
  expect(all.every((s) => s.createdAt instanceof Date)).toBe(true);
  expect(await client.listFirstPage()).toHaveLength(100);
  expect(api.calls.filter((c) => c === "list")).toHaveLength(4);
});

test("a sandbox record whose createdAt is missing or malformed still parses, with no age", async () => {
  const { api, client } = setup();
  const created = await client.create({ name: "fx-age", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  const get = api.get.bind(api);
  for (const createdAt of ["not a date", null, undefined]) {
    api.get = async (id) => ({ ...(await get(id)), createdAt }) as never;
    expect((await client.get(created.id)).createdAt).toBeNull();
  }
});

test("the headers of a network policy reach the platform and no read returns them", async () => {
  const { api, client } = setup();
  const networkPolicy = { type: "allow-list", hosts: ["a.test", "b.test"], headers: { "a.test": { authorization: "Bearer secret" } } } as const;
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy });
  expect(api.sandboxes.get(id)?.networkPolicy).toEqual(networkPolicy);
  for (const read of [await client.get(id), ...(await client.listAll())]) expect(read.networkPolicy).toEqual({ type: "allow-list", hosts: ["a.test", "b.test"] });
});

test("a stopped persistent sandbox keeps its files and resumes at the next exec; any other ends for good", async () => {
  const { api, client } = setup();
  const job = await client.create({ name: "job", source: { kind: "image" }, networkPolicy: { type: "allow-all" }, persistent: true });
  await client.writeFile(job.id, "/workspace/a", "kept");
  await client.stop(job.id);
  expect((await client.get(job.id)).status).toBe("suspended");
  await client.stop(job.id);
  expect((await client.waitUntilRunning(job.id)).status).toBe("running");
  expect(new TextDecoder().decode(await client.readFile(job.id, "/workspace/a"))).toBe("kept");

  const builder = await client.create({ name: "builder", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  await client.stop(builder.id);
  expect((await client.get(builder.id)).status).toBe("terminated");

  api.failNext("stop", Object.assign(new Error("gone"), { statusCode: 404 }));
  await client.stop(job.id);
  api.failNext("stop", Object.assign(new Error("server"), { statusCode: 500 }));
  await expect(client.stop(job.id)).rejects.toThrow("server");
});

test("a snapshot stops its sandbox, and a deleted one reads as null", async () => {
  const { client } = setup();
  const builder = await client.create({ name: "builder", source: { kind: "image" }, networkPolicy: { type: "allow-all" } });
  const snapshot = await client.snapshot(builder.id);
  expect((await client.get(builder.id)).status).toBe("terminated");
  await client.deleteSnapshot(snapshot.id);
  await client.deleteSnapshot(snapshot.id);
  expect(await client.getSnapshot(snapshot.id)).toBeNull();
});

test("an exec hands the platform a kill time after its own timeout, and setTimeout passes the seconds on", async () => {
  const { api, client } = setup();
  const { id } = await client.create({ name: "x", source: { kind: "image" }, networkPolicy: { type: "allow-all" }, timeoutSeconds: 600 });
  const kills: (number | undefined)[] = [];
  const exec = api.exec.bind(api);
  api.exec = (sandboxId, command, options) => (kills.push(options?.killAfterMs), exec(sandboxId, command, options));
  await client.exec(id, "true", { timeoutMs: 1_000 });
  expect(kills).toEqual([6_000]);
  expect(api.sandboxes.get(id)?.timeoutSeconds).toBe(600);
  await client.setTimeout(id, 3_600);
  expect(api.sandboxes.get(id)?.timeoutSeconds).toBe(3_600);
});
