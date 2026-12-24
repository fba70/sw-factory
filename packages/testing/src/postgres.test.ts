import pg from "pg";
import { describeDb, freshDatabase } from "./postgres";
import { expect, test } from "./test";

describeDb("the test database server", () => {
  test("a fresh database has a name of its own that marks it as a test's, and dropping it leaves nothing behind", async () => {
    const [first, second] = await Promise.all([freshDatabase(), freshDatabase()]);
    const names = [first, second].map((database) => new URL(database.url).pathname.slice(1));
    for (const name of names) expect(name).toMatch(/^sf_test_\d+_[0-9a-f]{32}$/);
    expect(new Set(names).size).toBe(2);
    await first.drop();
    const client = new pg.Client({ connectionString: second.url });
    await client.connect();
    const { rows } = await client.query("select datname from pg_database where datname = any($1)", [names]);
    await client.end();
    expect(rows).toEqual([{ datname: names[1] }]);
    await second.drop();
  });
});
