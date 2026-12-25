import { describe, expect, test } from "@factory/testing/test";
import { agentImage, configuredAgentImage } from "./image";
import { connectDashboardPlatform, connectPlatform, lazily } from "./platform";

const IMAGE = { FACTORY_SANDBOX_IMAGE: "factory-agent:test" };
const TOKEN = { VERCEL_TOKEN: "tok_test", VERCEL_TEAM_ID: "team_test", VERCEL_PROJECT_ID: "prj_test" };
const ENV = { ...IMAGE, ...TOKEN, BETTER_AUTH_URL: "https://factory.test" };

describe("connectPlatform", () => {
  test("names everything missing from the environment, the caller's own needs included", () => {
    expect(() => connectPlatform({}, "the task", ["DATABASE_URL"])).toThrow(
      "the task needs DATABASE_URL, FACTORY_SANDBOX_IMAGE, VERCEL_TOKEN, VERCEL_TEAM_ID, VERCEL_PROJECT_ID in its environment",
    );
    expect(() => connectPlatform({ ...ENV, FACTORY_SANDBOX_IMAGE: "" }, "the task")).toThrow("the task needs FACTORY_SANDBOX_IMAGE in its environment");
    expect(() => connectDashboardPlatform({}, "the dashboard")).toThrow("the dashboard needs VERCEL_TOKEN, VERCEL_TEAM_ID, VERCEL_PROJECT_ID in its environment");
  });

  test("a deployment signs in by itself, and an access token needs its team and project", () => {
    for (const own of [{ VERCEL: "1" }, { VERCEL_OIDC_TOKEN: "oidc" }]) {
      connectPlatform({ ...IMAGE, ...own }, "the task");
      connectDashboardPlatform(own, "the dashboard");
      expect(() => connectPlatform({ ...IMAGE, ...own, VERCEL_TOKEN: "tok_test" }, "the task")).toThrow("the task needs VERCEL_TEAM_ID, VERCEL_PROJECT_ID in its environment");
    }
  });

  test("hands out one client, the agent image and the public URL", async () => {
    const platform = connectPlatform(ENV, "the task");
    expect(await platform.sandboxes()).toBe(await platform.sandboxes());
    expect(platform.image).toEqual(agentImage(ENV));
    expect(await platform.publicUrl()).toBe("https://factory.test");
    await expect(connectPlatform({ ...IMAGE, ...TOKEN }, "the task").publicUrl()).rejects.toThrow("the task needs BETTER_AUTH_URL in its environment");
  });
});

test("the agent image's hash names its reference, and no image is null or an error that names the variable", () => {
  const first = agentImage(IMAGE);
  expect(first.image).toBe("factory-agent:test");
  expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(agentImage(IMAGE).hash).toBe(first.hash);
  expect(agentImage({ FACTORY_SANDBOX_IMAGE: "factory-agent:next" }).hash).not.toBe(first.hash);
  expect(configuredAgentImage({})).toBeNull();
  expect(() => agentImage({ FACTORY_SANDBOX_IMAGE: "" })).toThrow("FACTORY_SANDBOX_IMAGE is not set");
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
