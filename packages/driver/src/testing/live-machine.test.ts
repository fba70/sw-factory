import { SandboxClient } from "@factory/sandbox";
import { FakeSandboxApi, LocalSandboxApi } from "@factory/testing";
import { afterEach, expect, test } from "@factory/testing/test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { command, type Machine, openMachine, uploadDriver } from "./live-machine";

/** Stands in for util-linux: it checks the call and shows the script which user it runs as. */
const RUNUSER_SHIM = `#!/bin/sh
[ "$1 $2 $3" = "-u runner --" ] || { echo "runuser: $*" >&2; exit 99; }
shift 3
AS_USER=runner exec "$@"
`;
const TRICKY = `it's "quoted" $HOME \`date\` \\ * ;\n#`;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function scratch(): string {
  const dir = mkdtempSync(`${tmpdir()}/live-machine-`);
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function localMachine() {
  const bin = scratch();
  writeFileSync(`${bin}/runuser`, RUNUSER_SHIM);
  chmodSync(`${bin}/runuser`, 0o755);
  const api = new LocalSandboxApi({ PATH: `${bin}:${process.env.PATH}` });
  cleanups.push(() => api.dispose());
  const machine = await openMachine(new SandboxClient(api, { pollMs: 0 }), "local", async () => {});
  return { api, machine };
}

const fakeClient = () => {
  const api = new FakeSandboxApi();
  return { api, client: new SandboxClient(api, { pollMs: 0 }) };
};
const statuses = (api: FakeSandboxApi) => [...api.sandboxes.values()].map((sandbox) => sandbox.status);

test("a script and its words reach root's and runner's shell unchanged, and runner gets its own home and directory", async () => {
  const { api, machine } = await localMachine();
  const dir = `${api.root}/it's a dir`;
  mkdirSync(dir);

  expect(await machine.root(command("printf", "%s", TRICKY))).toBe(TRICKY);
  expect(await machine.runner(command("printf", "%s", TRICKY))).toBe(TRICKY);
  expect(await machine.root('echo "[$AS_USER]"')).toBe("[]\n");
  expect(await machine.runner(`echo "$AS_USER $HOME"; basename "$PWD"`, dir)).toBe("runner /home/runner\nit's a dir\n");
  expect(await machine.runner("pwd")).toBe("/\n");
});

test("exec returns a failure, and root and runner throw it with its stderr", async () => {
  const { machine } = await localMachine();
  expect(await machine.exec("echo out; echo err >&2; exit 3")).toEqual({ exitCode: 3, stdout: "out\n", stderr: "err\n" });
  await expect(machine.root("echo no root >&2; exit 4")).rejects.toThrow("no root");
  await expect(machine.runner("echo no runner >&2; exit 5")).rejects.toThrow("no runner");
  await expect(machine.runner("echo ran", "/no/such/dir")).rejects.toThrow("/no/such/dir");
});

test("a folder arrives whole, byte for byte, in directories others can enter, and a file arrives under its new name", async () => {
  const { api, machine } = await localMachine();
  const from = scratch();
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  mkdirSync(`${from}/sub dir/deep`, { recursive: true });
  writeFileSync(`${from}/top.txt`, "top");
  writeFileSync(`${from}/.hidden`, "hidden");
  writeFileSync(`${from}/sub dir/deep/it's.bin`, bytes);

  const to = `${api.root}/up/there`;
  await machine.upload(from, to);
  expect(Buffer.from(await machine.read(`${to}/top.txt`)).toString()).toBe("top");
  expect(Buffer.from(await machine.read(`${to}/.hidden`)).toString()).toBe("hidden");
  expect(Buffer.compare(await machine.read(`${to}/sub dir/deep/it's.bin`), bytes)).toBe(0);
  expect(statSync(`${to}/sub dir/deep`).mode & 0o777).toBe(0o755);

  await machine.upload(`${from}/top.txt`, `${api.root}/one/renamed.txt`);
  expect(Buffer.from(await machine.read(`${api.root}/one/renamed.txt`)).toString()).toBe("top");
});

test("the uploaded driver bundle starts in the machine", async () => {
  const { api, machine } = await localMachine();
  const dir = `${api.root}/srv/driver/test`;
  await uploadDriver(machine, dir);
  expect((await machine.root(`ls ${command(dir)}`)).trim().split("\n")).toEqual(["driver.mjs", "lens.mjs", "report-mcp.mjs"]);
  const refused = await machine.exec(command("node", `${dir}/driver.mjs`, "exec-command", "bad"));
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stderr).toContain("exec-command needs an absolute workspace");
});

test("the sandbox starts from the image without a network, does not persist, has a short life, and ends on close", async () => {
  const { api, client } = fakeClient();
  const machine = await openMachine(client, "suite", async () => {});
  const [sandbox] = [...api.sandboxes.values()];
  expect(sandbox).toMatchObject({ name: expect.stringMatching(/^suite-[0-9a-f]{8}$/), snapshotId: null, persistent: false, networkPolicy: { type: "deny-all" }, timeoutSeconds: 1_800, status: "running" });
  await machine.close();
  expect(statuses(api)).toEqual(["terminated"]);
});

test("a setup that fails ends the sandbox and keeps its error", async () => {
  const { api, client } = fakeClient();
  const setup = async (machine: Machine) => {
    await machine.root("true");
    throw new Error("setup broke");
  };
  await expect(openMachine(client, "suite", setup)).rejects.toThrow("setup broke");
  expect(statuses(api)).toEqual(["terminated"]);
});

test("a sandbox whose create lost its answer is found by its name and ended", async () => {
  const { api, client } = fakeClient();
  const create = api.create.bind(api);
  api.create = async (input) => {
    await create(input);
    throw new Error("socket hang up");
  };
  await expect(openMachine(client, "suite", async () => {})).rejects.toThrow("socket hang up");
  expect(statuses(api)).toEqual(["terminated"]);
});
