import { ActorId, jobActions, QuestionId, TurnId } from "@factory/core";
import { describe, expect, test } from "@factory/testing/test";
import { actsOf, EMPTY_VIEW, type JobView } from "../../live/timeline";
import { focusOf } from "./next-action";

const ME = { actor: ActorId.parse("user:me"), role: "owner" } as const;
const focus = (view: JobView) => focusOf(view, jobActions(actsOf(view), ME));
const question = { id: QuestionId.parse("q:turn_a:3"), source: "agent", text: "Which file?", options: [], turn: TurnId.parse("turn_a") } as const;
const decision = { headSha: "a".repeat(40), outcome: "would_merge" as const, blockers: [], reasons: [] };

describe("the job page's focus", () => {
  test("an open question leads", () => {
    expect(focus({ ...EMPTY_VIEW, stage: "waiting", question })).toBe("question");
  });

  test("an open PR with a merge decision leads with the merge", () => {
    expect(focus({ ...EMPTY_VIEW, stage: "pr", merge: { prState: "open", decision, merging: null, watch: null } })).toBe("merge");
  });

  test("a failed job leads with the retry, even when its last turn's PR failed", () => {
    expect(focus({ ...EMPTY_VIEW, stage: "failed" })).toBe("retry");
    const prFailed = { pr: { result: { kind: "failed" } } } as unknown as JobView["turns"][number];
    expect(focus({ ...EMPTY_VIEW, stage: "failed", turns: [prFailed] })).toBe("retry");
    expect(focus({ ...EMPTY_VIEW, stage: "implementing", turns: [prFailed] })).toBe("pr_failed");
  });

  test("a job that takes a message leads with the controls, and a merged job with no watch has nothing to lead with", () => {
    expect(focus({ ...EMPTY_VIEW, stage: "implementing" })).toBe("controls");
    expect(focus({ ...EMPTY_VIEW, stage: "merged" })).toBeNull();
  });
});
