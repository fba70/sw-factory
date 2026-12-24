import { describe, expect, test } from "@factory/testing/test";
import { readFileSync } from "node:fs";
import { parseCommandKill } from "../../src/command/crash";
import { CRASH_POINTS, parseSelfKill } from "../../src/turn/crash";
import { cellName, CRASH_MATRIX, CRASH_SCENARIOS } from "./crash";
import type { Step } from "./model";
import { plan } from "./plan";

const reachedOnce = CRASH_POINTS.filter((point) => {
  try {
    parseSelfKill(point);
    return true;
  } catch {
    return false;
  }
});

const crashAts = (component: string) => CRASH_MATRIX.flatMap((c) => (c.component === component && (c.kill.kind === "selfKill" || c.kill.kind === "commandKill") ? [c.kill.crashAt] : []));

describe("crash matrix", () => {
  test("every runTurn point a self-kill can hit has a task cell, plus one ingest batch and a cancelled run", () => {
    expect(reachedOnce).toEqual(["after-reserve", "after-create", "after-attach", "after-turn-started", "after-driver-start", "after-turn-ended"]);
    expect(crashAts("task")).toEqual([...reachedOnce, "ingest-after-commit@seq5"]);
    expect(CRASH_MATRIX.filter((c) => c.component === "task" && c.kill.kind === "fault").map(cellName)).toEqual(["crash-task-cancel-run"]);
  });

  test("every crashAt parses with the parser its task uses", () => {
    for (const spec of crashAts("task")) expect(() => parseSelfKill(spec)).not.toThrow();
    expect(crashAts("command")).toEqual(["before-exec", "after-exit", "after-output-commit@seq1"]);
    for (const spec of crashAts("command")) expect(() => parseCommandKill(spec)).not.toThrow();
  });

  test("the web and sandbox cells", () => {
    expect(CRASH_MATRIX.filter((c) => c.component === "web" || c.component === "sandbox").map(cellName)).toEqual(["crash-web-implementing", "crash-web-mid-turn", "crash-web-pr", "crash-sandbox-suspend", "crash-sandbox-terminate"]);
  });

  test("names are unique and every cell is a crash-gated scenario", () => {
    const names = CRASH_MATRIX.map(cellName);
    expect(new Set(names).size).toBe(names.length);
    expect(Object.keys(CRASH_SCENARIOS)).toEqual(names);
    for (const scenario of Object.values(CRASH_SCENARIOS)) expect(scenario.gate).toBe("crash");
  });

  test.each(CRASH_MATRIX.map(cellName))("%s ends merged once, and audits before the merge unless its sandbox is gone", (name) => {
    const steps = CRASH_SCENARIOS[name]?.steps ?? [];
    const at = (pred: (s: Step) => boolean) => steps.findIndex(pred);
    const merged = at((s) => s.do === "expect" && s.that.some((e) => e.kind === "merged"));
    expect(merged).toBeGreaterThan(0);
    expect(steps.at(-1)).toEqual({ do: "expect", job: "job", that: [{ kind: "noDuplicates" }] });
    const audit = at((s) => s.do === "audit");
    if (name === "crash-sandbox-terminate") expect(audit).toBe(-1);
    else expect(audit).toBeGreaterThan(at((s) => s.do === "expect" && s.that.some((e) => e.kind === "prOpened")));
    if (audit !== -1) expect(audit).toBeLessThan(merged);
  });

  test.each(CRASH_MATRIX.map(cellName))("%s renders a plan with one line per step", (name) => {
    const scenario = CRASH_SCENARIOS[name];
    if (!scenario) throw new Error(`no scenario ${name}`);
    expect(plan(name, scenario).slice(1, -1)).toHaveLength(scenario.steps.length);
  });

  test("each command cell checks the crashed command ended lost before the next command runs", () => {
    for (const cell of CRASH_MATRIX.filter((c) => c.component === "command")) {
      const steps = CRASH_SCENARIOS[cellName(cell)]?.steps ?? [];
      const crashed = steps.findIndex((s) => s.do === "command" && s.crashAt !== undefined);
      expect(steps[crashed + 1]).toEqual({ do: "expect", job: "job", that: [{ kind: "commandEnded", outcome: "lost" }] });
      expect(steps[crashed + 2]).toMatchObject({ do: "command", text: "git status --short" });
    }
  });

  test("crash-web-implementing triggers on a stage window that outlasts its poll", () => {
    expect(CRASH_SCENARIOS["crash-web-implementing"]?.steps[1]).toEqual({ do: "expect", job: "job", that: [{ kind: "stageIn", in: ["implementing", "verifying"] }], within: "30m", poll: "5s" });
  });

  test("cells that fault a running turn give it a slow first command, so the turn outlasts the poll", () => {
    const running = CRASH_MATRIX.filter((c) => c.kill.kind === "fault" && c.kill.when.kind === "turnRunning").map(cellName);
    expect(running).toEqual(["crash-task-cancel-run", "crash-web-mid-turn", "crash-sandbox-terminate"]);
    for (const name of running) {
      const start = CRASH_SCENARIOS[name]?.steps[0];
      expect(start?.do === "start" && start.prompt).toStartWith("First run the shell command `sleep 120`");
    }
  });

  test("docs/acceptance.md names every cell", async () => {
    const doc = readFileSync(new URL("../../../../docs/acceptance.md", import.meta.url), "utf8");
    for (const name of CRASH_MATRIX.map(cellName)) expect(doc).toContain(`\`${name}\``);
  });
});
