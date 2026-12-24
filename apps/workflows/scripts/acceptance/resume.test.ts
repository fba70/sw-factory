import { describe, expect, test } from "@factory/testing/test";
import { EXIT, type Io, main } from "./cli";
import { emptyRepo, fakeClock, fakeOps, JOB, turnView } from "./fixtures.test-support";
import type { Scenario } from "./model";
import type { JobView } from "./ops";
import { RunState } from "./state";

const HOUR = 3_600_000;
const QUESTION = "q:turn_1:0";
const SCENARIOS: Record<string, Scenario> = {
  waits: {
    gate: "live",
    summary: "asks, waits, resumes",
    steps: [
      { do: "start", as: "job", prompt: "ask first" },
      { do: "park", for: "24h" },
      { do: "answer", job: "job", option: 0 },
      { do: "expect", job: "job", that: [{ kind: "resumed" }], within: "30m" },
    ],
  },
};

const turns: JobView["turns"] = [
  turnView({ n: 1, state: "ended", outcome: "done", sessionId: "ses_1", resumed: false }),
  turnView({ n: 2, kind: "answer", state: "ended", outcome: "done", sessionId: "ses_1", resumed: true }),
];

function harness(start = 0) {
  const files = new Map<string, string>();
  const printed: string[] = [];
  const clock = fakeClock(start);
  const fake = fakeOps([{ stage: "waiting", question: { id: QUESTION } }, { stage: "implementing", turns }], { smokeAnswer: () => ({ job: JOB, ok: true }) });
  let connects = 0;
  const io: Io = {
    print: (line) => printed.push(line),
    connect: async () => (connects++, { ops: fake.ops, repo: emptyRepo, clock, log: () => {} }),
    readFile: async (path) => files.get(path) ?? null,
    writeFile: async (path, text) => void files.set(path, text),
  };
  const cli = (argv: string) => main(argv.split(" "), {}, io, SCENARIOS);
  const saved = () => RunState.parse(JSON.parse(files.get("s.json") ?? "null"));
  return { cli, io, files, printed, clock, calls: fake.calls, saved, connects: () => connects };
}

describe("a run split across a long park", () => {
  test("run parks past its deadline, saves the job, and exits 3", async () => {
    const h = harness();
    expect(await h.cli("run waits --local --deadline 5h --state s.json")).toBe(EXIT.parked);
    expect(h.saved()).toMatchObject({ scenario: "waits", next: 2, bindings: { job: JOB }, resumeAt: 24 * HOUR });
    expect(h.printed.at(-1)).toBe(`PARK  waits  until ${new Date(24 * HOUR).toISOString()}; after that, run: resume --state s.json`);
  });

  test("resume before the park ends exits 75, names the time, and calls nothing", async () => {
    const h = harness();
    await h.cli("run waits --local --deadline 5h --state s.json");
    const before = h.calls.length;
    expect(await h.cli("resume --state s.json --local --deadline 5h")).toBe(EXIT.notYet);
    expect(h.printed.at(-1)).toContain(`resumes at ${new Date(24 * HOUR).toISOString()}`);
    expect(h.calls).toHaveLength(before);
  });

  test("resume within reach of the park end sleeps the rest, then continues", async () => {
    const h = harness();
    await h.cli("run waits --local --deadline 5h --state s.json");
    const later = harness(22 * HOUR);
    later.files.set("s.json", h.files.get("s.json") as string);
    expect(await later.cli("resume --state s.json --local --deadline 5h")).toBe(EXIT.passed);
    expect(later.clock.slept[0]).toBe(2 * HOUR);
  });

  test("resume that would wake with no time left for the steps after the park exits 75 instead of sleeping", async () => {
    const h = harness();
    await h.cli("run waits --local --deadline 5h --state s.json");
    const later = harness(24 * HOUR - 10 * 60_000);
    later.files.set("s.json", h.files.get("s.json") as string);
    expect(await later.cli("resume --state s.json --local --deadline 20m")).toBe(EXIT.notYet);
    expect(later.clock.slept).toEqual([]);
    expect(later.calls).toEqual([]);
  });

  test("resume after the park answers the bound job and passes without a second smokeTurn", async () => {
    const h = harness();
    await h.cli("run waits --local --deadline 5h --state s.json");
    const later = harness(25 * HOUR);
    later.files.set("s.json", h.files.get("s.json") as string);
    expect(await later.cli("resume --state s.json --local")).toBe(EXIT.passed);
    expect(later.calls.map((c) => c.task)).toEqual(["jobState", "smokeAnswer", "jobState"]);
    expect(later.calls[1]?.args).toEqual([{ job: JOB, questionId: QUESTION, option: 0, requestId: expect.any(String) }]);
    expect(later.clock.slept).toEqual([]);
  });

  test("resume --dry-run prints the remaining plan and connects to nothing", async () => {
    const h = harness();
    await h.cli("run waits --local --deadline 5h --state s.json");
    const connects = h.connects();
    expect(await h.cli("resume --state s.json --dry-run")).toBe(EXIT.passed);
    expect(h.connects()).toBe(connects);
    const out = h.printed.slice(-2).join("\n");
    expect(out).toContain(`resume waits at step 3, not before ${new Date(24 * HOUR).toISOString()}; jobs: job=${JOB}`);
    expect(out).toContain("  3. answer job with option 0");
    expect(out).not.toContain("  1. start");
  });

  test("resume refuses a missing file and a live resume without the money flag", async () => {
    const h = harness();
    expect(await h.cli("resume --state s.json --local")).toBe(EXIT.refused);
    expect(h.printed.at(-1)).toBe("no state file at s.json");
    await h.cli("run waits --local --deadline 5h --state s.json");
    expect(await h.cli("resume --state s.json")).toBe(EXIT.refused);
    expect(h.printed.at(-1)).toContain("--i-understand-this-costs-money");
  });
});
