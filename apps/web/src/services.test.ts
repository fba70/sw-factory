import { afterEach, expect, test } from "@factory/testing/test";
import { createDatabase } from "@factory/db";
import { describeDb, freshDatabase, type StallProxy, stallProxy } from "@factory/testing";
import { checkHealth } from "./health";
import { db, pingDatabase } from "./services";

const viaProxy = (url: string, proxy: StallProxy) => {
  const routed = new URL(url);
  // Neon finds the database by host name, which the proxy hides, so the address names the endpoint and skips the name check.
  routed.searchParams.set("options", `endpoint=${routed.hostname.split(".")[0]}`);
  routed.searchParams.set("sslmode", "no-verify");
  routed.searchParams.delete("channel_binding");
  routed.host = `127.0.0.1:${proxy.port}`;
  return routed.toString();
};
const hostPort = (url: string) => ({ host: new URL(url).hostname, port: Number(new URL(url).port || 5432) });

describeDb("a connection that stops answering without closing", () => {
  const cleanup: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) await step();
  });

  test("Postgres: health recovers on the next probe instead of holding the pool's only slot", async () => {
    const database = await freshDatabase();
    const proxy = await stallProxy(hostPort(database.url));
    const { pool, end } = createDatabase(viaProxy(database.url, proxy), 1);
    cleanup.push(database.drop, end, proxy.close);
    const probe = () => checkHealth({ db: () => pingDatabase(pool) });

    expect((await probe()).health.db).toBe("ok");
    proxy.stallOpenConnections();
    expect((await probe()).health.db).toBe("error");
    expect((await probe()).health.db).toBe("ok");
  }, 60_000);
});

describeDb("the dashboard's pool", () => {
  test("bounds every statement at 15 s and runs without JIT", async () => {
    const database = await freshDatabase();
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = database.url;
    const shared = globalThis as { factoryDatabase?: unknown };
    delete shared.factoryDatabase;
    try {
      const { rows } = await db().pool.query<{ timeout: string; jit: string }>("select current_setting('statement_timeout') as timeout, current_setting('jit') as jit");
      expect(rows).toEqual([{ timeout: "15s", jit: "off" }]);
    } finally {
      await db().end();
      delete shared.factoryDatabase;
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      await database.drop();
    }
  });
});
