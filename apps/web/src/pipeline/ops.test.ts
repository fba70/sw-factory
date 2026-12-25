import { expect, test } from "@factory/testing/test";
import type { RunStatus } from "@factory/core";
import { handleOps, type OpsDeps } from "./ops";

const SECRET = "operator-secret-0123456789";
const URL_ = "https://factory.test/api/ops/tasks";

function setUp(status: RunStatus = "succeeded") {
  const started: unknown[] = [];
  const deps: OpsDeps = {
    secret: SECRET,
    isRunnable: async (task) => task === "ping",
    start: async (...call) => (started.push(call), { runId: "wrun_1" }),
    tasks: { status: async () => status, cancel: async () => "canceled" },
    outcome: async () => ({ value: { ok: true } }),
  };
  const call = (method: string, { body, query = "", secret = SECRET }: { body?: unknown; query?: string; secret?: string } = {}) =>
    handleOps(new Request(`${URL_}${query}`, { method, headers: { authorization: `Bearer ${secret}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), deps);
  return { deps, started, call };
}

test("the door does not exist without a secret, and a wrong secret starts nothing", async () => {
  const { deps, started, call } = setUp();
  expect((await call("POST", { body: { task: "ping" }, secret: "wrong" })).status).toBe(401);
  deps.secret = undefined;
  expect((await call("POST", { body: { task: "ping" } })).status).toBe(404);
  expect(started).toEqual([]);
});

test("a start passes the task, its arguments and its key; without a key each start is a new run", async () => {
  const { started, call } = setUp();
  expect(await (await call("POST", { body: { task: "ping", args: [1], key: "k" } })).json()).toEqual({ runId: "wrun_1" });
  await call("POST", { body: { task: "ping" } });
  await call("POST", { body: { task: "ping" } });
  expect(started[0]).toEqual(["ping", [1], "k"]);
  const keys = started.slice(1).map((start) => (start as [string, unknown[], string])[2]);
  expect(new Set(keys).size).toBe(2);
});

test("an unknown task and a malformed body are refused", async () => {
  const { started, call } = setUp();
  expect((await call("POST", { body: { task: "nope" } })).status).toBe(400);
  expect((await call("POST", { body: { args: [] } })).status).toBe(400);
  expect(started).toEqual([]);
});

test("a run answers its status, and its value only once it is over", async () => {
  expect(await (await setUp().call("GET", { query: "?run=wrun_1" })).json()).toEqual({ status: "succeeded", value: { ok: true } });
  expect(await (await setUp("running").call("GET", { query: "?run=wrun_1" })).json()).toEqual({ status: "running" });
  expect((await setUp().call("GET")).status).toBe(400);
  expect(await (await setUp().call("DELETE", { query: "?run=wrun_1" })).json()).toEqual({ result: "canceled" });
});
