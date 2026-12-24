import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { createDatabase } from "./pool";

describeDb("createDatabase", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await freshDatabase({});
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("turns JIT off on every connection, whatever the server's setting", async () => {
    const { pool, end } = createDatabase(database.url, 2);
    try {
      const settings = await Promise.all([pool.connect(), pool.connect()].map(async (connecting) => {
        const client = await connecting;
        try {
          return (await client.query<{ jit: string }>("show jit")).rows[0]?.jit;
        } finally {
          client.release();
        }
      }));
      expect(settings).toEqual(["off", "off"]);
    } finally {
      await end();
    }
  });

  test("ends a transaction left idle, so a dead reader never holds the event log back", async () => {
    const { pool, end } = createDatabase(database.url, 1);
    try {
      expect((await pool.query("show idle_in_transaction_session_timeout")).rows).toEqual([{ idle_in_transaction_session_timeout: "30s" }]);
    } finally {
      await end();
    }
  });

  test("cancels a statement past its timeout only when one is set", async () => {
    const bounded = createDatabase(database.url, 1, { statementTimeoutMs: 200 });
    const unbounded = createDatabase(database.url, 1);
    try {
      await expect(bounded.pool.query("select pg_sleep(1)")).rejects.toMatchObject({ code: "57014" });
      expect((await bounded.pool.query("select 1 as ok")).rows, "the pool slot is free again").toEqual([{ ok: 1 }]);
      expect((await unbounded.pool.query<{ statement_timeout: string }>("show statement_timeout")).rows[0]?.statement_timeout).toBe("0");
    } finally {
      await bounded.end();
      await unbounded.end();
    }
  });
});
