import { oneSlice, SandboxId } from "@factory/core";
import { type SandboxApi, SandboxClient } from "@factory/sandbox";
import { LocalSandboxApi } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { awaitDetached, detachedFiles, detachedState, launchDetached, readDetachedLog } from "./detached";
import { noTime } from "./slice-harness";

let api: LocalSandboxApi;
let sandboxId: SandboxId;
let n = 0;

beforeAll(async () => {
  api = new LocalSandboxApi();
  sandboxId = SandboxId.parse((await api.create({ name: "detached" })).id);
});
afterAll(() => api?.dispose());

const deps = () => ({ sandboxes: new SandboxClient(api as unknown as SandboxApi, { pollMs: 5 }) });
function place(limitSeconds = 30) {
  const files = detachedFiles(`${api.root}/detached`, `c${++n}`);
  return { files, limitSeconds, graceSeconds: 60, ran: `${api.root}/ran-${n}` };
}
const lines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").length : 0);
const longAgo = () => Math.floor(Date.now() / 1_000) - 40;

test("a launched command goes on over many looks, ends once with its exit code, and its env file is gone", async () => {
  const at = place();
  await launchDetached(deps(), sandboxId, { ...at, script: `. '${at.files.env}'; rm -f '${at.files.env}'; echo "$WORD" >> '${at.ran}'; sleep 1; echo said; exit 7`, env: "WORD=hello\n" });
  let looks = 1;
  let state = await awaitDetached(deps(), sandboxId, at, noTime);
  for (; state.kind === "running" && looks < 200; looks++) state = await awaitDetached(deps(), sandboxId, at, noTime);
  expect(looks, "each look is one slice").toBeGreaterThan(1);
  expect(state).toMatchObject({ kind: "exited", exitCode: 7 });
  expect(await readDetachedLog(deps(), sandboxId, at.files, 1_000)).toBe("said\n");
  expect(readFileSync(at.ran, "utf8")).toBe("hello\n");
  expect(existsSync(at.files.env)).toBe(false);
});

test("a second launch, beside a running one or after its end, never runs the command again", async () => {
  const at = place();
  const command = { ...at, script: `echo ran >> '${at.ran}'; sleep 0.5`, env: null };
  await Promise.all([launchDetached(deps(), sandboxId, command), launchDetached(deps(), sandboxId, command)]);
  expect(await awaitDetached(deps(), sandboxId, at, oneSlice)).toMatchObject({ kind: "exited", exitCode: 0 });
  await launchDetached(deps(), sandboxId, command);
  expect(await detachedState(deps(), sandboxId, at)).toMatchObject({ kind: "exited" });
  expect(lines(at.ran)).toBe(1);
});

test("a command whose runner died without an exit code reads as idle with its launches, and a new launch runs it", async () => {
  const at = place();
  mkdirSync(at.files.dir, { recursive: true });
  writeFileSync(at.files.launched, `${longAgo()}\n`);
  expect(await detachedState(deps(), sandboxId, at)).toEqual({ kind: "idle", launches: 1 });
  await launchDetached(deps(), sandboxId, { ...at, script: `echo ran >> '${at.ran}'`, env: null });
  expect(await awaitDetached(deps(), sandboxId, at, oneSlice)).toMatchObject({ kind: "exited", exitCode: 0 });
  expect(lines(at.ran)).toBe(1);
});

test("a command that never reaches its end is given up after five launches", async () => {
  const at = place();
  mkdirSync(at.files.dir, { recursive: true });
  writeFileSync(at.files.launched, `${longAgo()}\n`.repeat(5));
  await expect(detachedState(deps(), sandboxId, at)).rejects.toThrow("the command was launched 5 times and never reached its end");
});

test("a command past its limit is stopped in the sandbox, with no slice to watch it", async () => {
  const at = place(1);
  await launchDetached(deps(), sandboxId, { ...at, script: "sleep 20", env: null });
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(await detachedState(deps(), sandboxId, at)).toMatchObject({ kind: "exited", exitCode: 124 });
});

test("a cut log starts at a whole line, so half a secret never shows", async () => {
  const at = place();
  await launchDetached(deps(), sandboxId, { ...at, script: "echo secretsecretsecret; echo tail", env: null });
  await awaitDetached(deps(), sandboxId, at, oneSlice);
  expect(await readDetachedLog(deps(), sandboxId, at.files, 12)).toBe("tail\n");
});
