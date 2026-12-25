import { SandboxGroupId } from "@factory/core";
import { afterEach, describe, expect, test } from "@factory/testing/test";
import { connectDashboardPlatform, connectPlatform, lazily, localTasks } from "./platform";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const ENV = { RENDER_API_KEY: "rnd_test", RENDER_WORKSPACE_ID: "tea-test", FACTORY_WORKFLOW_SLUG: "wf-test", FACTORY_PUBLIC_URL: "https://factory.test" };

function recordHosts() {
  const hosts: string[] = [];
  globalThis.fetch = (async (input: Request | string | URL) => {
    hosts.push(new URL(input instanceof Request ? input.url : input).host);
    return Response.json({ id: "trn-1", taskRunId: "trn-1", status: "pending" });
  }) as typeof fetch;
  return hosts;
}

describe("connectPlatform", () => {
  test("names everything missing from the environment, the caller's own needs included, and calls nothing", () => {
    const hosts = recordHosts();
    expect(() => connectPlatform({}, "the task", ["DATABASE_URL"])).toThrow("the task needs DATABASE_URL, RENDER_API_KEY in its environment");
    expect(() => connectPlatform({ RENDER_API_KEY: "" }, "the task")).toThrow("the task needs RENDER_API_KEY in its environment");
    expect(() => connectDashboardPlatform({}, "the dashboard")).toThrow("the dashboard needs RENDER_API_KEY in its environment");
    connectPlatform(ENV, "the task", ["FACTORY_PUBLIC_URL"]);
    expect(hosts).toEqual([]);
  });

  test("resolves the group and the public URL from the environment, and hands out one client", async () => {
    const platform = connectPlatform({ ...ENV, RENDER_SANDBOX_GROUP_ID: "sbg-test" }, "the task");
    expect(platform.configuredGroup).toBe(SandboxGroupId.parse("sbg-test"));
    expect(await platform.groupId()).toBe(SandboxGroupId.parse("sbg-test"));
    expect(await platform.publicUrl()).toBe("https://factory.test");
    expect(await platform.sandboxes()).toBe(await platform.sandboxes());
  });

  test("an unset group is the default one, and an id of another kind is invalid and refused", async () => {
    for (const unset of [undefined, ""]) expect(connectPlatform({ ...ENV, RENDER_SANDBOX_GROUP_ID: unset }, "the task").configuredGroup).toBe("default");
    for (const wrong of ["my-group", "sbx-123", "tea-test", "sbg-; rm"]) {
      const platform = connectPlatform({ ...ENV, RENDER_SANDBOX_GROUP_ID: wrong }, "the task");
      expect(platform.configuredGroup, wrong).toBe("invalid");
      await expect(platform.groupId()).rejects.toThrow("is not a sandbox group id");
    }
  });
});

test("only the dashboard's tasks and localTasks reach the local workflow server, and a deployment never does", async () => {
  const hostOf = async (start: () => Promise<{ start: (task: "runTurn", args: unknown[], key: string) => Promise<unknown> }>) => {
    const hosts = recordHosts();
    await (await start()).start("runTurn", [], "key-1");
    return hosts;
  };
  const local = { ...ENV, FACTORY_LOCAL_DEV: "true" };
  expect(await hostOf(() => connectDashboardPlatform(local, "x").tasks())).toEqual(["localhost:8120"]);
  expect(await hostOf(async () => localTasks({}))).toEqual(["localhost:8120"]);
  expect(await hostOf(() => connectPlatform(local, "x").tasks())).toEqual(["api.render.com"]);
  for (const deployed of [{ RENDER: "true" }, { VERCEL: "1" }]) expect(await hostOf(() => connectDashboardPlatform({ ...local, ...deployed }, "x").tasks())).toEqual(["api.render.com"]);
});

test("lazily connects once, and tries again after a failure", async () => {
  let calls = 0;
  const get = lazily(async () => {
    if (++calls === 1) throw new Error("down");
    return calls;
  });
  await expect(get()).rejects.toThrow("down");
  expect(await Promise.all([get(), get()])).toEqual([2, 2]);
  expect(calls).toBe(2);
});
