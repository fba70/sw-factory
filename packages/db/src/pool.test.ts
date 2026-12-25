import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { migrate } from "./migrate";
import { createDatabase, REQUEST_STATEMENT_TIMEOUT_MS } from "./pool";

/** Neon's pooled address of the same database. */
const pooled = (direct: string): string => {
  const url = new URL(direct);
  url.hostname = url.hostname.replace(/^[^.]+/, "$&-pooler");
  return url.href;
};

describeDb("Neon's pooled address", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    // A copy of the template database does not carry the defaults, so this run stores them.
    await migrate(database.url);
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  test("gets the limits from the database, where migrate stored them", async () => {
    const { pool, end } = createDatabase(pooled(database.url), 1, { statementTimeoutMs: REQUEST_STATEMENT_TIMEOUT_MS });
    try {
      const { rows } = await pool.query("select current_setting('jit') as jit, current_setting('statement_timeout') as statement, current_setting('idle_in_transaction_session_timeout') as idle");
      expect(rows).toEqual([{ jit: "off", statement: "15s", idle: "30s" }]);
    } finally {
      await end();
    }
  });

  test("the direct address still lifts the statement limit for long tasks", async () => {
    const { pool, end } = createDatabase(database.url, 1);
    try {
      expect((await pool.query("show statement_timeout")).rows).toEqual([{ statement_timeout: "0" }]);
    } finally {
      await end();
    }
  });

  test("refuses work that needs another limit or a session", async () => {
    expect(() => createDatabase(pooled(database.url), 1)).toThrow("use the direct address");
    await expect(migrate(pooled(database.url))).rejects.toThrow("migrate needs the direct database address");
  });
});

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
