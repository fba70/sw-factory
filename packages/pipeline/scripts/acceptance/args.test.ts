import { describe, expect, test } from "@factory/testing/test";
import { parseArgs, parseDuration } from "./args";
import type { Scenario } from "./model";
import { SCENARIOS as REAL } from "./scenarios";

const SCENARIOS: Record<string, Scenario> = {
  cheap: { gate: "live", summary: "", steps: [] },
  crashy: { gate: "crash", summary: "", steps: [] },
  waits: { gate: "live", summary: "", steps: [{ do: "park", for: "24h" }] },
};

const parse = (argv: string, env: Record<string, string> = {}) => parseArgs(argv.split(" ").filter(Boolean), env, SCENARIOS);
const refusal = (argv: string, env: Record<string, string> = {}) => {
  const args = parse(argv, env);
  return "usage" in args ? args.usage.split("\n")[0] : null;
};

describe("parseDuration", () => {
  test("reads seconds, minutes and hours", () => {
    expect(parseDuration("30s")).toBe(30_000);
    expect(parseDuration("20m")).toBe(1_200_000);
    expect(parseDuration("5h")).toBe(18_000_000);
  });

  test("rejects anything else", () => {
    for (const text of ["", "0m", "5", "1.5h", "5d", "m", "-1s"]) expect(parseDuration(text)).toBeNull();
  });
});

describe("parseArgs", () => {
  test("list", () => expect(parse("list")).toEqual({ kind: "list" }));

  test("a paid live run carries its options", () => {
    expect(parse("run cheap --i-understand-this-costs-money --deadline 2h --poll 10s")).toEqual({
      kind: "run",
      scenarios: ["cheap"],
      statePath: null,
      dryRun: false,
      local: false,
      stopAfter: null,
      deadlineMs: 7_200_000,
      pollMs: 10_000,
      waitMs: null,
      paid: true,
    });
  });

  test("a dry run and a local run need no money flag", () => {
    expect(parse("run cheap --dry-run")).toMatchObject({ kind: "run", dryRun: true, paid: false });
    expect(parse("run cheap --local --stop-after 7")).toMatchObject({ kind: "run", local: true, stopAfter: 7 });
  });

  test("a live run without the money flag is refused", () => {
    expect(refusal("run cheap")).toBe("cheap: a live run spends model and sandbox money: pass --i-understand-this-costs-money");
  });

  test("a crash scenario needs the money flag and ACCEPTANCE_CRASH=1, except in a dry run", () => {
    expect(refusal("run crashy")).toContain("--i-understand-this-costs-money");
    expect(refusal("run crashy --i-understand-this-costs-money")).toContain("ACCEPTANCE_CRASH=1");
    expect(refusal("run crashy --local")).toContain("ACCEPTANCE_CRASH=1");
    expect(refusal("run crashy --i-understand-this-costs-money", { ACCEPTANCE_CRASH: "true" })).toContain("ACCEPTANCE_CRASH=1");
    expect(parse("run crashy --i-understand-this-costs-money", { ACCEPTANCE_CRASH: "1" })).toMatchObject({ kind: "run", scenarios: ["crashy"] });
    expect(parse("run crashy --dry-run")).toMatchObject({ kind: "run", dryRun: true });
  });

  test("one refused scenario refuses the whole run", () => {
    expect(refusal("run cheap crashy --i-understand-this-costs-money")).toContain("crashy:");
  });

  test("--wait and --state carry through a run", () => {
    expect(parse("run waits --local --wait 1m --state s.json")).toMatchObject({ kind: "run", scenarios: ["waits"], waitMs: 60_000, statePath: "s.json" });
    expect(parse("run cheap crashy --dry-run --state s.json")).toMatchObject({ kind: "run", statePath: "s.json" });
  });

  test("a scenario that parks runs alone when it saves state", () => {
    expect(refusal("run cheap waits --dry-run --state s.json")).toBe("waits parks across runs, so with --state it runs alone");
    expect(parse("run cheap waits --dry-run")).toMatchObject({ kind: "run", scenarios: ["cheap", "waits"] });
  });

  test("resume reads a state file and takes the run options", () => {
    expect(parse("resume --state s.json --local --stop-after 5 --deadline 1h --wait 1m")).toEqual({
      kind: "resume",
      statePath: "s.json",
      dryRun: false,
      local: true,
      stopAfter: 5,
      deadlineMs: 3_600_000,
      pollMs: 30_000,
      waitMs: 60_000,
      paid: false,
    });
    expect(parse("resume --state s.json")).toMatchObject({ kind: "resume", paid: false });
  });

  test("resume refuses a missing state file and a scenario name", () => {
    expect(refusal("resume --local")).toBe("resume needs --state <file>");
    expect(refusal("resume --state")).toBe('--state takes a file path, not ""');
    expect(refusal("resume --state --local")).toBe('--state takes a file path, not "--local"');
    expect(refusal("resume cheap --state s.json")).toBe('resume reads its scenario from --state, not "cheap"');
  });

  test("bad input is a usage error", () => {
    expect(refusal("")).toBe("name a command");
    expect(refusal("go cheap")).toBe("unknown command go");
    expect(refusal("run")).toBe("name at least one scenario");
    expect(refusal("run nope --dry-run")).toBe("unknown scenario nope; known: cheap, crashy, waits");
    expect(refusal("run cheap --dry-run --wait 1d")).toBe('--wait takes a duration like 30s, 20m or 5h, not "1d"');
    expect(refusal("run cheap --dry-run --fast")).toBe("unknown option --fast");
    expect(refusal("run cheap --dry-run --stop-after 0")).toBe('--stop-after takes a step number, not "0"');
    expect(refusal("run cheap --dry-run --stop-after")).toBe('--stop-after takes a step number, not ""');
    expect(refusal("run cheap --dry-run --deadline 3d")).toBe('--deadline takes a duration like 30s, 20m or 5h, not "3d"');
    expect(refusal("list extra")).toBe("unknown command list");
  });

  test("a trailing * selects every scenario with that prefix, once, and an exact name still works", () => {
    const names = (argv: string) => {
      const args = parseArgs(argv.split(" "), {}, REAL);
      return "usage" in args || args.kind !== "run" ? args : args.scenarios;
    };
    const crash = Object.keys(REAL).filter((n) => n.startsWith("crash-"));
    expect(crash).toHaveLength(13);
    expect(names("run crash-* --dry-run")).toEqual(crash);
    expect(names("run crash-task-* --dry-run")).toEqual(crash.filter((n) => n.startsWith("crash-task-")));
    expect(names("run crash-sandbox-terminate crash-sandbox-* --dry-run")).toEqual(["crash-sandbox-terminate", "crash-sandbox-stop"]);
    expect(names("run takeover --dry-run")).toEqual(["takeover"]);
    expect(refusal("run crash-nope-* --dry-run")).toBe("no scenario starts with crash-nope-");
    expect(refusal("run crash-*-stop --dry-run")).toStartWith("unknown scenario crash-*-stop");
  });

  test("a real crash cell refuses the money flag alone and ACCEPTANCE_CRASH alone", () => {
    const first = (argv: string, env: Record<string, string>) => {
      const args = parseArgs(argv.split(" "), env, REAL);
      return "usage" in args ? args.usage.split("\n")[0] : args.kind;
    };
    expect(first("run crash-sandbox-stop --i-understand-this-costs-money", {})).toBe("crash-sandbox-stop: a crash scenario kills parts of the deployed factory: also set ACCEPTANCE_CRASH=1");
    expect(first("run crash-sandbox-stop", { ACCEPTANCE_CRASH: "1" })).toBe("crash-sandbox-stop: a live run spends model and sandbox money: pass --i-understand-this-costs-money");
    expect(first("run crash-* --i-understand-this-costs-money", { ACCEPTANCE_CRASH: "1" })).toBe("run");
    expect(first("run harnesses crash-sandbox-stop --i-understand-this-costs-money", {})).toStartWith("crash-sandbox-stop:");
  });
});
