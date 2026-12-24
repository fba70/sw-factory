import { describe, expect, test } from "@factory/testing/test";
import { type SandboxApi, SandboxClient } from "@factory/sandbox";
import { FAKE_DEFAULT_GROUP, FakeSandboxApi } from "@factory/testing";
import { localFaults, renderFaults, type RunControl } from "./faults";

const KEY = "rnd_test";

function fakeRender(services: { id: string; name: string }[], restart = 202) {
  const requests: { method: string; url: string; auth: string | null }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requests.push({ method, url, auth: new Headers(init?.headers).get("authorization") });
    if (method === "GET" && url.startsWith("https://api.render.com/v1/services?")) return Response.json(services.map((service) => ({ service, cursor: "c" })));
    if (method === "POST" && /\/v1\/services\/[^/]+\/restart$/.test(url)) return new Response(null, { status: restart });
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  return { fetchFn, requests };
}

function fakeRuns(attempts = 3) {
  const cancelled: string[] = [];
  const runs: RunControl = { cancelTaskRun: async (id) => void cancelled.push(id), getTaskRun: async () => ({ attempts: Array.from({ length: attempts }, () => ({})), status: "canceled" }) };
  return { runs, cancelled };
}

const noSandboxes = () => Promise.reject(new Error("no sandbox call expected"));

describe("renderFaults", () => {
  test("restartWeb finds factory-web by name and type, then POSTs its restart, and an empty FACTORY_WEB_NAME keeps the default", async () => {
    const { fetchFn, requests } = fakeRender([
      { id: "srv-web", name: "factory-web" },
      { id: "srv-other", name: "factory-web-staging" },
    ]);
    await renderFaults({ apiKey: KEY, env: { FACTORY_WEB_NAME: "" }, runs: fakeRuns().runs, sandboxes: noSandboxes, fetchFn }).restartWeb();
    expect(requests).toEqual([
      { method: "GET", url: "https://api.render.com/v1/services?name=factory-web&type=web_service&limit=100", auth: `Bearer ${KEY}` },
      { method: "POST", url: "https://api.render.com/v1/services/srv-web/restart", auth: `Bearer ${KEY}` },
    ]);
  });

  test("FACTORY_WEB_NAME picks another service", async () => {
    const { fetchFn, requests } = fakeRender([{ id: "srv-b", name: "web-b" }]);
    await renderFaults({ apiKey: KEY, env: { FACTORY_WEB_NAME: "web-b" }, runs: fakeRuns().runs, sandboxes: noSandboxes, fetchFn }).restartWeb();
    expect(requests.map((r) => r.url)).toEqual(["https://api.render.com/v1/services?name=web-b&type=web_service&limit=100", "https://api.render.com/v1/services/srv-b/restart"]);
  });

  test.each([
    [0, []],
    [2, [
      { id: "srv-1", name: "factory-web" },
      { id: "srv-2", name: "factory-web" },
    ]],
  ] as const)("refuses to restart when %i services match, and POSTs nothing", async (count, services) => {
    const { fetchFn, requests } = fakeRender([...services]);
    const error = await renderFaults({ apiKey: KEY, env: {}, runs: fakeRuns().runs, sandboxes: noSandboxes, fetchFn }).restartWeb().catch((e: unknown) => e);
    expect((error as Error).message).toBe(`${count} web services are named factory-web; set FACTORY_WEB_NAME to the one to restart`);
    expect(requests.filter((r) => r.method === "POST")).toEqual([]);
  });

  test("a refused restart throws with the status", async () => {
    const { fetchFn } = fakeRender([{ id: "srv-web", name: "factory-web" }], 404);
    await expect(renderFaults({ apiKey: KEY, env: {}, runs: fakeRuns().runs, sandboxes: noSandboxes, fetchFn }).restartWeb()).rejects.toThrow("POST /v1/services/srv-web/restart returned 404");
  });

  test("cancelRun cancels the named run and runAttempts counts its attempts", async () => {
    const { runs, cancelled } = fakeRuns(2);
    const faults = renderFaults({ apiKey: KEY, env: {}, runs, sandboxes: noSandboxes, fetchFn: fakeRender([]).fetchFn });
    await faults.cancelRun("trn-1");
    expect(cancelled).toEqual(["trn-1"]);
    expect(await faults.runAttempts("trn-1")).toBe(2);
    expect(await faults.runStatus("trn-1")).toBe("canceled");
  });

  test("terminateSandbox ends the sandbox and sandboxStatus reads it back", async () => {
    const api = new FakeSandboxApi();
    const created = (await api.create({ sandboxGroupId: FAKE_DEFAULT_GROUP, name: "factory-turn" })) as { id: string };
    const client = new SandboxClient(api as unknown as SandboxApi);
    const faults = renderFaults({ apiKey: KEY, env: {}, runs: fakeRuns().runs, sandboxes: async () => client, fetchFn: fakeRender([]).fetchFn });
    expect(await faults.sandboxStatus(created.id)).toBe("running");
    await faults.terminateSandbox(created.id);
    expect(await faults.sandboxStatus(created.id)).toBe("terminated");
    await expect(faults.terminateSandbox("not-a-sandbox")).rejects.toThrow("expected sbx-");
  });
});

describe("localFaults", () => {
  test("reaches the local run API and refuses what only Render has", async () => {
    const { runs, cancelled } = fakeRuns(1);
    const faults = localFaults(runs);
    await faults.cancelRun("local-run");
    expect(cancelled).toEqual(["local-run"]);
    expect(await faults.runAttempts("local-run")).toBe(1);
    for (const refused of [faults.restartWeb(), faults.terminateSandbox("sbx-1"), faults.sandboxStatus("sbx-1")]) await expect(refused).rejects.toThrow("needs a live run");
  });
});
