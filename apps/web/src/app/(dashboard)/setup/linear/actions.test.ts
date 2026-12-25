import { actorOf } from "@factory/core";
import { createDatabase, type Database, schema, sealingKeysFrom, sourceConfig, sourceOutbound } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, mockModule, test } from "@factory/testing/test";
import { eq } from "drizzle-orm";
import * as services from "../../../../services";

let database: Database | undefined;
const started: string[] = [];
let startRefusal: Error | null = null;
const KEYS = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "l".repeat(32) });

mockModule(import.meta.resolve("../../../../principal"), ({
  requireCan: async () => ({ id: "owner1", actor: actorOf("owner1"), email: "octocat@example.test", role: "owner", sessionId: "s1" }),
}));
mockModule(import.meta.resolve("next/cache"), ({ revalidatePath: () => {} }));
mockModule(import.meta.resolve("../../../../services"), ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
  sealingKey: () => KEYS,
  tasks: async () => ({
    start: async (_task: string, _input: unknown, key: string) => {
      if (startRefusal) throw startRefusal;
      started.push(key);
      return { runId: "trn-1" };
    },
  }),
}));

const { saveLinear } = await import("./actions");

const formOf = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ defaultRepo: "", oauthClientId: "", oauthClientSecret: "", ...fields })) form.set(name, value);
  return form;
};

describeDb("the Linear setup page's save action", () => {
  let pg: TestDatabase;
  const facts = () => database!.db.select({ payload: schema.events.payload }).from(schema.events).where(eq(schema.events.stream, "source:linear"));

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 1);
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("a save records one source.saved, and a repeat of an older form writes nothing and starts no check", async () => {
    const older = formOf({ apiKey: "lin_api_older", requestId: crypto.randomUUID() });
    const newer = formOf({ apiKey: "lin_api_newer", requestId: crypto.randomUUID() });
    expect(await saveLinear({ kind: "idle" }, older)).toEqual({ kind: "checking" });
    expect(await saveLinear({ kind: "idle" }, newer)).toEqual({ kind: "checking" });
    const starts = started.length;
    expect(await saveLinear({ kind: "idle" }, older), "the older form again").toEqual({ kind: "saved" });
    expect(started, "a repeat starts no check").toHaveLength(starts);
    expect((await sourceOutbound(database!.db, KEYS, "linear", "candidate"))?.apiKey, "the newer key stays the candidate").toBe("lin_api_newer");
    expect((await facts()).map((f) => f.payload)).toEqual([older, newer].map((form) => ({ by: actorOf("owner1"), request_id: form.get("requestId") })));
    expect(JSON.stringify(await facts())).not.toContain("lin_api");
  });

  test("a form with no request id saves nothing", async () => {
    const before = await facts();
    expect(await saveLinear({ kind: "idle" }, formOf({ apiKey: "lin_api_stale" }))).toEqual({ kind: "error", message: "The form is incomplete. Reload the page." });
    expect(await facts()).toEqual(before);
  });

  test.each(["short", "lin_api_", "xoxb-not-linear-0000"])("a key %p that is not shaped like a Linear key is refused on its field and saves nothing", async (apiKey) => {
    const before = await facts();
    expect(await saveLinear({ kind: "idle" }, formOf({ apiKey, requestId: crypto.randomUUID() }))).toMatchObject({ kind: "error", field: "apiKey" });
    expect(await facts()).toEqual(before);
  });

  test("a bad key and a bad default repository are both named in one refusal", async () => {
    const state = await saveLinear({ kind: "idle" }, formOf({ apiKey: "short", defaultRepo: "acme/missing", requestId: crypto.randomUUID() }));
    expect(state).toMatchObject({ kind: "error", field: "apiKey", message: "Nothing was saved: 2 fields need a fix.", fields: { apiKey: expect.any(String), defaultRepo: expect.any(String) } });
  });

  test("a save whose check cannot start reads Failed, not Checking", async () => {
    startRefusal = new Error("connectLinear is not registered");
    try {
      expect(await saveLinear({ kind: "idle" }, formOf({ apiKey: "lin_api_unstarted", requestId: crypto.randomUUID() }))).toMatchObject({ kind: "error", message: expect.stringContaining("did not start") });
    } finally {
      startRefusal = null;
    }
    expect(await sourceConfig(database!.db, "linear")).toMatchObject({ state: "failed", detail: expect.stringContaining("did not start") });
  });
});
