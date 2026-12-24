import { SandboxId } from "@factory/core";
import { afterAll, beforeAll, describe, expect, test } from "@factory/testing/test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localLens } from "./local-lens";

const root = realpathSync(mkdtempSync(join(tmpdir(), "lens-local-")));
mkdirSync(join(root, "sandboxes"));
writeFileSync(join(root, "sandboxes", "sbx-0a1b.json"), JSON.stringify({ env: { GREETING: "from the entry" }, name: null }));

/** A Lens whose inspector is `code`: it answers `not_found` with whatever detail the code computes, so the detail shows what the command saw. */
const lensRunning = (code: string, wallMs?: number) => localLens(root, { clock: () => new Date(0), script: () => ({ code, sha12: "000000000000" }), ...(wallMs ? { limits: { wallMs } } : {}) });
const answer = (detail: string) => `const req = JSON.parse(process.argv.at(-1)); console.log(JSON.stringify({ ok: false, refusal: "not_found", detail: ${detail} }));`;
const slot = (sandboxId = "sbx-0a1b") => ({ sandboxId: SandboxId.parse(sandboxId), workspace: "/workspace/d-abc", base: "a".repeat(40) });

describe("the local Lens", () => {
  const SECRET = "LOCAL_LENS_TEST_SECRET";
  beforeAll(() => {
    process.env[SECRET] = "dashboard only";
  });
  afterAll(() => {
    delete process.env[SECRET];
  });

  test("runs the inspector in the root with PATH, HOME and the entry's env, and none of the dashboard's other env", async () => {
    const lens = lensRunning(answer(`[process.env.GREETING, process.cwd(), process.env.${SECRET} ?? "unset", Boolean(process.env.PATH), process.env.HOME === ${JSON.stringify(process.env.HOME)}].join("|")`));
    expect(await lens.diff(slot())).toEqual({ ok: false, refusal: "not_found", detail: `from the entry|${root}|unset|true|true` });
  });

  test("a non-zero exit reaches the Lens with its code and stderr", async () => {
    const lens = lensRunning('console.error("oops"); process.exit(3);');
    expect(await lens.diff(slot())).toEqual({ ok: false, refusal: "unreachable", detail: "the inspector exited 3: oops" });
  });

  test("a sandbox with no entry, or an id that is not a sandbox id, reads as expired without running anything", async () => {
    const lens = lensRunning('(await import("node:fs")).writeFileSync("ran", "");');
    expect(await lens.diff(slot("sbx-ffff"))).toMatchObject({ ok: false, refusal: "expired" });
    expect(await lens.diff({ ...slot(), sandboxId: "../sandboxes/sbx-0a1b" as SandboxId })).toMatchObject({ ok: false, refusal: "expired" });
    expect(existsSync(join(root, "ran"))).toBe(false);
  });

  test("a read past the wall time stops the command and answers timeout", async () => {
    const lens = lensRunning("setTimeout(() => {}, 5_000);", 200);
    expect(await lens.diff(slot())).toMatchObject({ ok: false, refusal: "timeout" });
  });

  test("the Lens reads /workspace/<key> under the root's workspace, as the driver does", async () => {
    expect(await lensRunning(answer("req.workspace")).diff(slot())).toEqual({ ok: false, refusal: "not_found", detail: join(root, "workspace", "d-abc") });
  });
});
