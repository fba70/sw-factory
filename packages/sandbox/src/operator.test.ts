import { describe, expect, test } from "@factory/testing/test";
import { restartWebService } from "./operator";

const KEY = "rnd_test";

function fakeServices(services: readonly { id: string; name: string }[], restart = 202) {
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

describe("restartWebService", () => {
  test("finds factory-web by name and type, then POSTs its restart, and an empty FACTORY_WEB_NAME keeps the default", async () => {
    const { fetchFn, requests } = fakeServices([
      { id: "srv-web", name: "factory-web" },
      { id: "srv-other", name: "factory-web-staging" },
    ]);
    await restartWebService(KEY, { FACTORY_WEB_NAME: "" }, fetchFn);
    expect(requests).toEqual([
      { method: "GET", url: "https://api.render.com/v1/services?name=factory-web&type=web_service&limit=100", auth: `Bearer ${KEY}` },
      { method: "POST", url: "https://api.render.com/v1/services/srv-web/restart", auth: `Bearer ${KEY}` },
    ]);
  });

  test("FACTORY_WEB_NAME picks another service", async () => {
    const { fetchFn, requests } = fakeServices([{ id: "srv-b", name: "web-b" }]);
    await restartWebService(KEY, { FACTORY_WEB_NAME: "web-b" }, fetchFn);
    expect(requests.map((r) => r.url)).toEqual(["https://api.render.com/v1/services?name=web-b&type=web_service&limit=100", "https://api.render.com/v1/services/srv-b/restart"]);
  });

  test.each([
    [0, []],
    [2, [
      { id: "srv-1", name: "factory-web" },
      { id: "srv-2", name: "factory-web" },
    ]],
  ] as const)("refuses to restart when %i services match, and POSTs nothing", async (count, services) => {
    const { fetchFn, requests } = fakeServices(services);
    await expect(restartWebService(KEY, {}, fetchFn)).rejects.toThrow(`${count} web services are named factory-web; set FACTORY_WEB_NAME to the one to restart`);
    expect(requests.filter((r) => r.method === "POST")).toEqual([]);
  });

  test("a refused restart throws with the status", async () => {
    const { fetchFn } = fakeServices([{ id: "srv-web", name: "factory-web" }], 404);
    await expect(restartWebService(KEY, {}, fetchFn)).rejects.toThrow("POST /v1/services/srv-web/restart returned 404");
  });
});
