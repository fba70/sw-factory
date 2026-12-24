import { describe, expect, test } from "@factory/testing/test";
import { EFFECT_RETRY, EffectResult, lostRunError, nextEffectAttempt } from "./effects";

describe("source note effects", () => {
  test("a recorded GitHub comment id still parses, and a Linear comment's UUID parses too", () => {
    expect(EffectResult.parse({ kind: "commented", commentId: 4242, action: "created" })).toEqual({ kind: "commented", commentId: 4242, action: "created" });
    const uuid = "5f0c2e7a-1b3d-4c8e-9a6f-2d4b8e1c3a70";
    expect(EffectResult.parse({ kind: "commented", commentId: uuid, action: "edited" })).toEqual({ kind: "commented", commentId: uuid, action: "edited" });
    expect(EffectResult.safeParse({ kind: "commented", commentId: 0, action: "created" }).success).toBe(false);
    expect(EffectResult.safeParse({ kind: "commented", commentId: "", action: "created" }).success).toBe(false);
  });
});

describe("nextEffectAttempt", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const lapsed = new Date(now.getTime() - 1);
  const inFlight = (attempt: number, leaseUntil = lapsed) => ({ state: "in_flight" as const, attempt, runId: "trn-lost", leaseUntil });

  test("takes over a lost run's attempt past its lease, and waits for a live lease", () => {
    expect(nextEffectAttempt(inFlight(1), "trn-me", now)).toEqual({ kind: "perform", attempt: 2, fresh: true });
    expect(nextEffectAttempt(inFlight(1, new Date(now.getTime() + 1_000)), "trn-me", now)).toEqual({ kind: "wait", until: new Date(now.getTime() + 1_000) });
    expect(nextEffectAttempt(inFlight(1), "trn-lost", now), "a retry of the same run resumes its own attempt").toEqual({ kind: "perform", attempt: 1, fresh: false });
  });

  test("#123: the takeovers stop at the retry budget, and the effect gives up instead of an endless next attempt", () => {
    expect(nextEffectAttempt(inFlight(EFFECT_RETRY.attempts - 1), "trn-me", now)).toMatchObject({ kind: "perform", attempt: EFFECT_RETRY.attempts });
    expect(nextEffectAttempt(inFlight(EFFECT_RETRY.attempts), "trn-me", now)).toEqual({ kind: "give_up", attempt: EFFECT_RETRY.attempts, error: lostRunError("trn-lost", EFFECT_RETRY.attempts) });
  });
});
