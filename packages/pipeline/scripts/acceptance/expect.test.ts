import { describe, expect, test } from "@factory/testing/test";
import { jobCommentMarker } from "@factory/github";
import { check, needsOf, terminalMiss } from "./expect";
import { JOB, jobView, pull, repo, snap, turnView } from "./fixtures.test-support";
import type { Expect } from "./model";
import type { TurnView } from "./ops";

const BRANCH = "factory/d-qey73zrm";
const BRANCH_A2 = "factory/d-qey73zrm-a2";
const MARKER = jobCommentMarker(JOB);
const byBot = (body: string) => ({ body, bot: true });
const byHuman = (body: string) => ({ body, bot: false });
const REVERT_BODY = "Main went red.\n\n<!-- factory:revert:mrg_1 -->";

const turn = (n: number, state: string): TurnView => turnView({ n, state });
const ok = (that: Expect[], s: Parameters<typeof check>[1]) => expect(check(that, s)).toEqual([]);
const misses = (that: Expect[], s: Parameters<typeof check>[1]) => check(that, s);

describe("each expectation", () => {
  test("stage", () => {
    ok([{ kind: "stage", is: "waiting" }], snap({ job: jobView({ stage: "waiting" }) }));
    expect(misses([{ kind: "stage", is: "merged" }], snap({ job: jobView({ stage: "pr" }) }))).toEqual(["stage is pr, expected merged"]);
  });

  test("turnLive reads the latest turn only", () => {
    ok([{ kind: "turnLive" }], snap({ job: jobView({ turns: [turn(1, "ended"), turn(2, "running")] }) }));
    expect(misses([{ kind: "turnLive" }], snap({ job: jobView({ turns: [turn(1, "running"), turn(2, "ended")] }) }))).toHaveLength(1);
  });

  test("turnsIdle fails while any turn is pending", () => {
    ok([{ kind: "turnsIdle" }], snap({ job: jobView({ turns: [turn(1, "ended")] }) }));
    expect(misses([{ kind: "turnsIdle" }], snap({ job: jobView({ turns: [turn(1, "ended"), turn(2, "pending")] }) }))).toEqual(["turn 2 of attempt 1 is still live"]);
  });

  test("questionOpen", () => {
    ok([{ kind: "questionOpen" }], snap({ job: jobView({ stage: "waiting", question: { id: "q_1" } }) }));
    expect(misses([{ kind: "questionOpen" }], snap({ job: jobView() }))).toHaveLength(1);
  });

  test("steerApplied looks at the newest steer, not an interrupt", () => {
    const controls = [
      { id: "c1", kind: "steer", steerApplied: true },
      { id: "c2", kind: "steer", steerApplied: false },
      { id: "c3", kind: "interrupt", steerApplied: null },
    ];
    expect(misses([{ kind: "steerApplied" }], snap({ job: jobView({ controls }) }))).toEqual(["steer c2 is not applied yet"]);
    ok([{ kind: "steerApplied" }], snap({ job: jobView({ controls: controls.slice(0, 1) }) }));
    expect(misses([{ kind: "steerApplied" }], snap({ job: jobView() }))).toEqual(["the job has no steer"]);
  });

  test("driver reads the last takeover result", () => {
    const takeover = (driver: unknown) => ({ job: JOB, ok: true, driver });
    ok([{ kind: "driver", held: true }], snap({ takeover: takeover({ by: "act_owner" }) }));
    ok([{ kind: "driver", held: false }], snap({ takeover: takeover(null) }));
    expect(misses([{ kind: "driver", held: false }], snap({ takeover: takeover({ by: "act_owner" }) }))).toEqual(["the job is still held by a driver"]);
  });

  test("commandSucceeded needs outcome ok and exit 0", () => {
    const command = (ended: { outcome: string; exit_code: number | null } | null) => ({ job: JOB, id: "cmd_1", command: { state: ended ? ("ended" as const) : ("running" as const), ended } });
    ok([{ kind: "commandSucceeded" }], snap({ command: command({ outcome: "ok", exit_code: 0 }) }));
    expect(misses([{ kind: "commandSucceeded" }], snap({ command: command({ outcome: "exit_nonzero", exit_code: 1 }) }))).toEqual(["command cmd_1 ended exit_nonzero with exit 1"]);
    expect(misses([{ kind: "commandSucceeded" }], snap({ command: command(null) }))).toEqual(["command cmd_1 is running"]);
  });

  test("commandEnded reads the last command's recorded outcome", () => {
    const command = (ended: { outcome: string; exit_code: number | null } | null) => ({ job: JOB, id: "cmd_1", command: { state: ended ? ("ended" as const) : ("running" as const), ended } });
    ok([{ kind: "commandEnded", outcome: "lost" }], snap({ command: command({ outcome: "lost", exit_code: null }) }));
    expect(misses([{ kind: "commandEnded", outcome: "lost" }], snap({ command: command({ outcome: "ok", exit_code: 0 }) }))).toEqual(["command cmd_1 ended ok, expected lost"]);
    expect(misses([{ kind: "commandEnded", outcome: "lost" }], snap())).toEqual(["no command ran"]);
  });

  test("stageIn holds for any listed stage", () => {
    ok([{ kind: "stageIn", in: ["implementing", "verifying"] }], snap({ job: jobView({ stage: "verifying" }) }));
    expect(misses([{ kind: "stageIn", in: ["implementing", "verifying"] }], snap({ job: jobView({ stage: "pr" }) }))).toEqual(["stage is pr, expected implementing or verifying"]);
  });

  test("merged needs the stage and the GitHub PR both merged", () => {
    const job = jobView({ stage: "merged", pr: { number: 7, state: "merged", head: "abc" } });
    ok([{ kind: "merged" }], snap({ job, repo: repo({ pulls: [pull({ number: 7, head: BRANCH, state: "closed", merged: true })] }) }));
    expect(misses([{ kind: "merged" }], snap({ job, repo: repo({ pulls: [pull({ number: 7, head: BRANCH, state: "closed" })] }) }))).toEqual(["PR #7 is closed and not merged on GitHub"]);
    expect(misses([{ kind: "merged" }], snap({ job: { ...job, stage: "pr" }, repo: repo({ pulls: [pull({ number: 7, head: BRANCH, merged: true })] }) }))).toEqual(["stage is pr, expected merged"]);
  });

  test("reverted needs exactly one merged factory revert PR for the job's PR", () => {
    const job = jobView({ stage: "merged", pr: { number: 7, state: "merged", head: "abc" } });
    const original = pull({ number: 7, head: BRANCH, merged: true, state: "closed" });
    const revert = (number: number, merged: boolean) => pull({ number, head: `revert-7-${number}`, title: 'Revert "Add sentinel" (#7)', body: REVERT_BODY, merged, state: merged ? "closed" : "open" });
    ok([{ kind: "reverted" }], snap({ job, repo: repo({ pulls: [original, revert(8, true)] }) }));
    expect(misses([{ kind: "reverted" }], snap({ job, repo: repo({ pulls: [original, revert(8, false)] }) }))).toEqual(["revert PR #8 is open and not merged"]);
    expect(misses([{ kind: "reverted" }], snap({ job, repo: repo({ pulls: [original, pull({ number: 9, head: "x", title: 'Revert "Other" (#17)', body: REVERT_BODY, merged: true })] }) }))).toEqual([
      "PR #7 has 0 revert PRs, expected exactly one",
    ]);
  });

  test("resumed holds when the answer turn ran the asking turn's session and says it resumed", () => {
    const asked = { ...turn(1, "ended"), sessionId: "ses_1" };
    const answer = (over: Partial<TurnView> = {}): TurnView => ({ ...turn(2, "ended"), kind: "answer", sessionId: "ses_1", resumed: true, ...over });
    const resumedIn = (turns: TurnView[]) => misses([{ kind: "resumed" }], snap({ job: jobView({ turns }) }));
    expect(resumedIn([asked, answer()])).toEqual([]);
    expect(resumedIn([asked, answer(), { ...turn(3, "ended"), kind: "ci_fix", sessionId: "ses_9" }])).toEqual([]);
    expect(resumedIn([asked, answer({ sessionId: "ses_2" })])).toEqual(["answer turn 2 ran session ses_2, not ses_1 from turn 1"]);
    expect(resumedIn([asked, answer({ resumed: false })])).toEqual(["answer turn 2 reports resumed false, expected true"]);
    expect(resumedIn([asked, answer({ sessionId: null, resumed: null })])).toEqual(["answer turn 2 is ended and has no session yet"]);
    expect(resumedIn([asked])).toEqual(["no turn has run since the question was answered"]);
  });

  test("file", () => {
    ok([{ kind: "file", path: "a.yml", present: true }], snap({ repo: repo({ files: { "a.yml": true } }) }));
    expect(misses([{ kind: "file", path: "a.yml", present: true, because: "See the docs." }], snap({ repo: repo({ files: { "a.yml": false } }) }))).toEqual([
      "a.yml is absent on the default branch, expected present. See the docs.",
    ]);
  });
});

describe("noDuplicates", () => {
  const merged = jobView({ stage: "merged", attempt: 2, pr: { number: 12, state: "merged", head: "abc" } });

  test("an attempt-2 PR on its own branch is not a duplicate of attempt 1's closed PR", () => {
    const pulls = [pull({ number: 11, head: BRANCH, state: "closed" }), pull({ number: 12, head: BRANCH_A2, state: "closed", merged: true })];
    ok([{ kind: "noDuplicates" }], snap({ job: merged, repo: repo({ pulls, comments: { 11: [byBot(MARKER)], 12: [byBot(`${MARKER}\nupdated`), byHuman("a human comment")] } }) }));
  });

  test("two PRs on one attempt branch fail", () => {
    const pulls = [pull({ number: 11, head: BRANCH, state: "closed" }), pull({ number: 13, head: BRANCH, state: "open" })];
    expect(misses([{ kind: "noDuplicates" }], snap({ job: jobView(), repo: repo({ pulls }) }))).toEqual([`branch ${BRANCH} has 2 PRs: #11, #13`]);
  });

  test("two factory comments for the job on one PR fail", () => {
    const pulls = [pull({ number: 11, head: BRANCH })];
    expect(misses([{ kind: "noDuplicates" }], snap({ job: jobView(), repo: repo({ pulls, comments: { 11: [byBot(MARKER), byHuman("lgtm"), byBot(`${MARKER} again`)] } }) }))).toEqual([
      "PR #11 has 2 factory comments for the job",
    ]);
  });

  test("a human quoting the factory comment is not a duplicate", () => {
    const pulls = [pull({ number: 11, head: BRANCH })];
    ok([{ kind: "noDuplicates" }], snap({ job: jobView(), repo: repo({ pulls, comments: { 11: [byBot(MARKER), byHuman(`> ${MARKER}\n> the factory said this`)] } }) }));
  });

  test("two merged PRs and two reverts of one merge fail", () => {
    const pulls = [
      pull({ number: 11, head: BRANCH, merged: true, state: "closed" }),
      pull({ number: 12, head: BRANCH_A2, merged: true, state: "closed" }),
      pull({ number: 20, head: "r1", title: 'Revert "x" (#12)', body: REVERT_BODY }),
      pull({ number: 21, head: "r2", title: 'Revert "x" (#12)', body: REVERT_BODY }),
    ];
    expect(misses([{ kind: "noDuplicates" }], snap({ job: merged, repo: repo({ pulls }) }))).toEqual(["the job has 2 merged PRs: #11, #12", "PR #12 has 2 revert PRs: #20, #21"]);
  });
});

describe("reads and early stops", () => {
  test("needsOf asks GitHub only for what the expectations read", () => {
    expect(needsOf([{ kind: "turnLive" }])).toEqual({ job: true, run: false, sandbox: false, repo: null });
    expect(needsOf([{ kind: "file", path: "a", present: true }])).toEqual({ job: false, run: false, sandbox: false, repo: { jobHeads: false, reverts: false, files: ["a"] } });
    expect(needsOf([{ kind: "merged" }, { kind: "noDuplicates" }])).toEqual({ job: true, run: false, sandbox: false, repo: { jobHeads: true, reverts: true, files: [] } });
  });

  test("a failed job stops the wait unless failing was expected", () => {
    const failed = snap({ job: jobView({ stage: "failed" }) });
    expect(terminalMiss([{ kind: "merged" }], failed)).toBe("the job failed");
    expect(terminalMiss([{ kind: "stage", is: "failed" }], failed)).toBeNull();
    expect(terminalMiss([{ kind: "merged" }], snap({ job: jobView({ stage: "pr" }) }))).toBeNull();
  });
});
