import { expect, test } from "@factory/testing/test";
import { connectOperator } from "./operator";

const ENV = { FACTORY_URL: "https://factory.test", FACTORY_OPS_SECRET: "ops-secret" };

function recorder(answers: { status?: number; body: unknown }[]) {
  const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method!, url, auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
    const answer = answers.shift()!;
    return Response.json(answer.body, { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { calls, operator: connectOperator(ENV, "the kit", { fetchFn, pollMs: 0 }) };
}

test("the operator names what its environment misses", () => {
  expect(() => connectOperator({}, "the kit")).toThrow("the kit needs FACTORY_URL, FACTORY_OPS_SECRET in its environment");
  expect(() => connectOperator({ FACTORY_URL: ENV.FACTORY_URL }, "the kit")).toThrow("the kit needs FACTORY_OPS_SECRET in its environment");
});

test("runTask starts the task and reads it until it is over", async () => {
  const { calls, operator } = recorder([
    { body: { runId: "run 1" } },
    { body: { status: "pending" } },
    { body: { status: "unknown" } },
    { body: { status: "succeeded", value: { swept: 2 } } },
  ]);
  expect(await operator.runTask("reconcile", [{ job: "J-1" }], "key-1")).toEqual({ status: "succeeded", value: { swept: 2 } });
  expect(calls[0]).toEqual({ method: "POST", url: "https://factory.test/api/ops/tasks", auth: "Bearer ops-secret", body: { task: "reconcile", args: [{ job: "J-1" }], key: "key-1" } });
  expect(calls.slice(1).map((call) => `${call.method} ${call.url} ${call.auth}`)).toEqual(Array(3).fill("GET https://factory.test/api/ops/tasks?run=run+1 Bearer ops-secret"));
});

test("a failed run is a result, a cancel tells what it found, and a refused call throws its status without the secret", async () => {
  const { calls, operator } = recorder([
    { body: { runId: "r" } },
    { body: { status: "failed", error: "boom" } },
    { body: { result: "over" } },
    { status: 401, body: { error: "unauthorized" } },
  ]);
  expect(await operator.runTask("runTurn", [])).toEqual({ status: "failed", error: "boom" });
  expect(calls[0]!.body).toEqual({ task: "runTurn", args: [] });
  expect(await operator.runs.cancelTaskRun("r")).toBe("over");
  expect(calls.at(-1)).toMatchObject({ method: "DELETE", url: "https://factory.test/api/ops/tasks?run=r" });
  const refused = await operator.runs.getTaskRun("r").catch((error: unknown) => error);
  expect(refused).toMatchObject({ statusCode: 401 });
  expect((refused as Error).message).not.toContain("ops-secret");
});
