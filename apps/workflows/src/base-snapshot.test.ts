import { expect, test } from "@factory/testing/test";
import { readFileSync } from "node:fs";
import { runBuildBaseSnapshot } from "./base-snapshot";

test("the task fails fast, naming each missing variable, before it calls anything", async () => {
  await expect(runBuildBaseSnapshot("trn-test", { DATABASE_URL: "postgres://x" })).rejects.toThrow("buildBaseSnapshot needs RENDER_API_KEY in the environment");
  await expect(runBuildBaseSnapshot("trn-test", {})).rejects.toThrow("needs RENDER_API_KEY and DATABASE_URL");
});

test("the sandbox image pins Bun exactly, for the repos whose own tools need it", () => {
  const provision = readFileSync(new URL("../../../packages/sandbox/provision/base.sh", import.meta.url), "utf8");
  expect(provision).toMatch(/^BUN_VERSION=\d+\.\d+\.\d+$/m);
});
