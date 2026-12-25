import { describe, expect, test } from "@factory/testing/test";
import { evidenceCheckOf, evidenceLine, outputTail, parseSummary, planChecks, supersededHead } from "./evidence";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
describe("planChecks", () => {
  const recipe = { setup: ["bun install"], checks: { test: "bun test", build: "bun run build" }, env: [{ name: "STRIPE_KEY", purpose: "tests", required: true }] };

  test("the recipe's checks, in check order", () => {
    expect(planChecks({ recipe, packageJson: null, files: [] })).toEqual({
      source: "recipe",
      setup: ["bun install"],
      checks: [
        { name: "test", command: "bun test" },
        { name: "build", command: "bun run build" },
      ],
      envNames: ["STRIPE_KEY"],
    });
  });

  test("without a recipe, package.json scripts by the lockfile's package manager", () => {
    expect(planChecks({ recipe: null, packageJson: JSON.stringify({ scripts: { lint: "eslint", test: "vitest", dev: "next dev" } }), files: ["bun.lock"] })).toEqual({
      source: "package",
      setup: ["bun install --frozen-lockfile"],
      checks: [
        { name: "test", command: "bun run test" },
        { name: "lint", command: "bun run lint" },
      ],
      envNames: [],
    });
    expect(planChecks({ recipe: null, packageJson: JSON.stringify({ scripts: { test: "jest" } }), files: [] }).checks[0]?.command).toBe("npm run test");
  });

  test("a repo without a lockfile installs with npm install, because npm ci needs one", () => {
    const plan = planChecks({ recipe: null, packageJson: JSON.stringify({ scripts: { test: "jest" } }), files: [] });
    expect(plan.setup).toEqual(["npm install"]);
  });

  test("a broken or missing package.json defines nothing", () => {
    expect(planChecks({ recipe: null, packageJson: "{not json", files: [] }).source).toBe("none");
    expect(planChecks({ recipe: null, packageJson: null, files: [] }).checks).toEqual([]);
  });
});

describe("outputTail", () => {
  test("redacts credentials by name, by shape and by value, and caps the tail", () => {
    const secretValue = "s3cr3t-value-0123456789";
    const tail = outputTail(
      [
        "connecting with STRIPE_KEY=sk_live_abc123456789",
        "token ghp_abcdefghijklmnopqrstuvwxyz0123",
        "Authorization: Bearer abcdefghijklmnop",
        "https://user:hunter2hunter2@example.com/repo.git",
        `the value is ${secretValue} here`,
        ...Array.from({ length: 60 }, (_, i) => `line ${i}`),
      ]
        .reverse()
        .join("\n"),
      { envNames: ["STRIPE_KEY"], secrets: [secretValue] },
    );
    for (const leaked of ["sk_live_abc123456789", "ghp_abcdefghijklmnopqrstuvwxyz0123", "abcdefghijklmnop", "hunter2hunter2", secretValue]) {
      expect(tail, `the tail keeps no ${leaked.slice(0, 6)}…`).not.toContain(leaked);
    }
    expect(tail.split("\n").length).toBeLessThanOrEqual(40);
    expect(tail.length).toBeLessThanOrEqual(4000);
    expect(outputTail("x".repeat(100_000)).length).toBeLessThanOrEqual(4000);
  });
});

describe("evidenceLine", () => {
  const summary = (over: Record<string, unknown> = {}) =>
    parseSummary({
      sha: SHA_A,
      attempt: 1,
      clean: true,
      producer: "agent",
      source: "package",
      at: new Date(0).toISOString(),
      checks: [
        { name: "test", passed: true, exitCode: 0, durationMs: 1 },
        { name: "lint", passed: true, exitCode: 0, durationMs: 1 },
      ],
      ...over,
    });

  test("what a card says about the latest evidence", () => {
    expect(evidenceLine(summary(), SHA_A, { expected: true })).toEqual({ text: "Verified at aaaaaaa · 2/2 checks", tone: "success" });
    expect(evidenceLine(summary(), SHA_B, { expected: true })).toEqual({ text: "Not verified at head", tone: "warning" });
    expect(evidenceLine(null, null, { expected: true })).toEqual({ text: "Not verified at head", tone: "warning" });
    expect(evidenceLine(null, null, { expected: false })).toBeNull();
    expect(evidenceLine(summary({ clean: false }), SHA_A, { expected: true })?.text).toBe("Not verified at aaaaaaa · uncommitted changes");
    expect(evidenceLine(summary({ checks: [{ name: "test", passed: false, exitCode: 1, durationMs: 1 }] }), null, { expected: true })?.text).toBe("Checks failed at aaaaaaa · 0/1 check");
  });
});

test("evidenceCheckOf times a check from its start to its end, and only exit 0 passes", () => {
  const check = (exitCode: number | null) =>
    evidenceCheckOf({ name: "test", command: "npm test" }, { exitCode, output: "the key is hunter2hunter2", startedAt: new Date(1_000), endedAt: new Date(1_250) }, { secrets: ["hunter2hunter2"] });
  expect(check(0)).toEqual({ name: "test", command: "npm test", exitCode: 0, startedAt: new Date(1_000).toISOString(), durationMs: 250, outputTail: "the key is [redacted]", passed: true });
  expect([check(1).passed, check(null).passed]).toEqual([false, false]);
});

test("a head is superseded once another head's checks started after its own", () => {
  expect(supersededHead(["a", "b"], "a")).toBe(true);
  expect(supersededHead(["a", "b"], "b")).toBe(false);
  expect(supersededHead(["a", "b", "a"], "a"), "a head pushed again").toBe(false);
});
