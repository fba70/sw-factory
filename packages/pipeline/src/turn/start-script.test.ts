import { buildStepOf, startScript } from "@factory/core";
import { runSync } from "@factory/testing";
import { expect, test } from "@factory/testing/test";

const run = (commands: string[]) => {
  const started = Date.now();
  const { exitCode, stdout } = runSync(["bash", "-c", `out=$(mktemp); (${startScript(commands, "/", { user: null, settleSeconds: 1 })}\n) >"$out" 2>&1; st=$?; cat "$out"; rm -f "$out"; exit $st`]);
  return { exitCode, out: stdout.toString(), ms: Date.now() - started };
};

test("a command that keeps running holds nothing up, and the next one starts", () => {
  const { exitCode, out, ms } = run(["sleep 15", "echo second; pwd"]);
  expect(exitCode).toBe(0);
  expect(out).toContain("second\n/\n");
  expect(ms).toBeLessThan(10_000);
});

test("a command that ends with an error within the settle time stops the rest and is named", () => {
  const { exitCode, out } = run(["true", "exit 3", "echo never"]);
  expect(exitCode).toBe(21);
  expect(out).toContain("== start 2 exited 3");
  expect(out).not.toContain("== start 3");
  expect(buildStepOf(21)).toBe("a start command failed");
});
