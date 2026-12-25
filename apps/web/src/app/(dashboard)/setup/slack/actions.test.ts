import { actorOf } from "@factory/core";
import { createDatabase, type Database, listActivity, saveSourceConnection, schema, sealingKeysFrom, sourceConfig, sourceOutbound, updateSourceConfig } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, mockModule, test } from "@factory/testing/test";
import { eq } from "drizzle-orm";
import * as services from "../../../../services";

let database: Database | undefined;
const started: string[] = [];
let startRefusal: Error | null = null;
const KEYS = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "n".repeat(32) });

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

const { changeSlackDestination, saveSlack } = await import("./actions");

const CREDENTIALS = { botToken: "xoxb-fake-bot-token-0002", signingSecret: "a".repeat(32), clientId: "123.456", clientSecret: "b".repeat(32), notify: "owner_dm", channel: "" };

describeDb("the Slack setup page's destination action", () => {
  let pg: TestDatabase;

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 1);
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("saving a destination clears the problem and starts the owner's DM failure streak over", async () => {
    await saveSourceConnection(
      database!.db,
      KEYS,
      "slack",
      {
        config: { teamId: "T0FACTORY", teamName: "Factory Team", botUserId: "U0BOT", oauthClientId: null, notify: { kind: "owner_dm" }, notifyFrom: null },
        inbound: { signingSecret: "0".repeat(32), oauthClientSecret: null },
        outbound: { botToken: "xoxb-fake-bot-token-0001" },
        state: "connected",
      },
      actorOf("owner1"),
    );
    await updateSourceConfig(database!.db, "slack", { notifyFailures: 3, notifyProblem: "Slack would not open the owner's DM" });
    const form = new FormData();
    form.set("notify", "owner_dm");
    form.set("channel", "");
    expect(await changeSlackDestination({ kind: "idle" }, form)).toEqual({ kind: "saved" });
    expect((await sourceConfig(database!.db, "slack"))?.config).toMatchObject({ notifyProblem: null, notifyFailures: 0 });
  });

  test("saving the credentials records one source.saved naming no credential, and resubmitting an older form changes nothing", async () => {
    const facts = () => database!.db.select({ type: schema.events.type, payload: schema.events.payload }).from(schema.events).where(eq(schema.events.stream, "source:slack"));
    const formOf = (fields: Record<string, string>) => {
      const form = new FormData();
      for (const [name, value] of Object.entries({ ...CREDENTIALS, ...fields })) form.set(name, value);
      return form;
    };
    const older = formOf({ requestId: crypto.randomUUID() });
    const newer = formOf({ requestId: crypto.randomUUID(), botToken: "xoxb-fake-bot-token-0003" });
    expect(await saveSlack({ kind: "idle" }, older)).toEqual({ kind: "checking" });
    expect(await saveSlack({ kind: "idle" }, newer)).toEqual({ kind: "checking" });
    const starts = started.length;
    expect(await saveSlack({ kind: "idle" }, older), "the older form again").toEqual({ kind: "repeated" });
    expect(started, "a repeat starts no check").toHaveLength(starts);
    expect((await sourceOutbound(database!.db, KEYS, "slack"))?.botToken, "the newer token stays").toBe("xoxb-fake-bot-token-0003");
    const saved = await facts();
    expect(saved.map((f) => f.payload)).toEqual([older, newer].map((form) => ({ by: actorOf("owner1"), request_id: form.get("requestId") })));
    expect(JSON.stringify(saved)).not.toContain("xoxb-");
    const [entry] = (await listActivity(database!.db, { limit: 1 })).entries;
    expect(entry).toMatchObject({ actor: actorOf("owner1"), action: "saved_source", subject: { kind: "source", source: "slack" } });

    expect(await saveSlack({ kind: "idle" }, formOf({ botToken: "xoxb-fake-bot-token-0004" })), "a form with no request id saves nothing").toMatchObject({ kind: "error" });
    expect(await facts()).toHaveLength(2);
    expect((await sourceOutbound(database!.db, KEYS, "slack"))?.botToken).toBe("xoxb-fake-bot-token-0003");
  });

  test("a save with several bad fields names every one of them at once", async () => {
    const form = new FormData();
    for (const [name, value] of Object.entries({ ...CREDENTIALS, requestId: crypto.randomUUID(), signingSecret: "short", clientId: "abc", notify: "channel", channel: "general" })) form.set(name, value);
    const state = await saveSlack({ kind: "idle" }, form);
    expect(state).toMatchObject({ kind: "error", field: "signingSecret", message: "Nothing was saved: 3 fields need a fix." });
    expect(state.kind === "error" ? Object.keys(state.fields ?? {}) : []).toEqual(["signingSecret", "clientId", "channel"]);
  });

  test("a save whose check cannot start reads Failed, not Checking", async () => {
    const form = new FormData();
    for (const [name, value] of Object.entries({ ...CREDENTIALS, requestId: crypto.randomUUID() })) form.set(name, value);
    startRefusal = new Error("connectSlack is not registered");
    try {
      expect(await saveSlack({ kind: "idle" }, form)).toEqual({ kind: "not_started" });
    } finally {
      startRefusal = null;
    }
    expect(await sourceConfig(database!.db, "slack")).toMatchObject({ state: "failed", detail: expect.stringContaining("did not start") });
  });

  test.each([
    [{ botToken: "xoxp-user-token-000000" }, "botToken"],
    [{ signingSecret: "short" }, "signingSecret"],
    [{ clientId: "abc" }, "clientId"],
    [{ clientSecret: "x".repeat(32) }, "clientSecret"],
    [{ notify: "channel", channel: "" }, "channel"],
    [{ notify: "channel", channel: "general" }, "channel"],
  ] as const)("a refused save names the field %p is about and saves nothing", async (fields, refused) => {
    const before = await database!.db.select().from(schema.events).where(eq(schema.events.stream, "source:slack"));
    const form = new FormData();
    for (const [name, value] of Object.entries({ ...CREDENTIALS, requestId: crypto.randomUUID(), ...fields })) form.set(name, value);
    expect(await saveSlack({ kind: "idle" }, form)).toMatchObject({ kind: "error", field: refused });
    expect(await database!.db.select().from(schema.events).where(eq(schema.events.stream, "source:slack"))).toHaveLength(before.length);
  });
});
