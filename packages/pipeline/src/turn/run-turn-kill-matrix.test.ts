import { describeDb } from "@factory/testing";
import { describe, expect, test } from "@factory/testing/test";
import { CRASH_POINTS } from "./crash";
import { api, audit, clean, eventsWithoutMessageParts, scenario, SETUP_POINTS, setUpRunTurn, spawns, throwOnNthHit, TIMEOUT, untilReturns } from "./run-turn-harness";

describeDb("runTurn, killed at each point", () => {
  setUpRunTurn();

  describe("the kill matrix: a run that dies at any point converges to the clean run's events", () => {
    test.each(CRASH_POINTS.filter((point) => point !== "after-refresh-fetch" && !SETUP_POINTS.includes(point)).flatMap((point) => [1, 2].map((k) => [point, k] as const)))(
      "%s, hit %d",
      async (point, k) => {
        const reference = await clean();
        const crash = throwOnNthHit(point, k);
        const s = await scenario({ crash: crash.hook });
        const created = api.created.length;
        const { result } = await untilReturns(s.deps, s.claimed.turn);
        if (k === 1) expect(crash.fired(), `${point} was reached`).toBe(true);
        expect(result.outcome).toBe("done");
        expect(await eventsWithoutMessageParts(s.claimed)).toEqual(reference.shape);
        expect((await audit(s)).failures).toEqual([]);
        expect(api.created.length - created, "one sandbox created").toBe(1);
        expect(spawns(s), "one agent spawned").toBe(1);
        expect(new Set(s.deps.tasks.starts.map((start) => start.key)), "one openPr key and one kick key").toEqual(new Set([`openPr:${s.claimed.turn}`, `advanceJob:${s.claimed.job}:turn:${s.claimed.turn}`]));
      },
      TIMEOUT,
    );
  });
});
