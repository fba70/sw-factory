import { expect, test } from "@factory/testing/test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localSandboxRoot } from "./local-root";

test("the local sandbox root is FACTORY_LOCAL_SANDBOX_ROOT, and a missing or empty one falls back to the temp directory", () => {
  expect(localSandboxRoot({ FACTORY_LOCAL_SANDBOX_ROOT: "/x" })).toBe("/x");
  expect(localSandboxRoot({ FACTORY_LOCAL_SANDBOX_ROOT: "" })).toBe(join(tmpdir(), "factory-local-sandboxes"));
  expect(localSandboxRoot({})).toBe(join(tmpdir(), "factory-local-sandboxes"));
});
