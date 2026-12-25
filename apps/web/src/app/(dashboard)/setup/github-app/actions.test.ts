import { type Action, actorOf, can, type Role } from "@factory/core";
import { createDatabase, type Database, recordWebhookRun } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, mockModule, test } from "@factory/testing/test";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import * as services from "../../../../services";

let role: Role = "owner";
let database: Database | undefined;
const started: { task: string; args: unknown[]; key: string }[] = [];

mockModule(import.meta.resolve("../../../../principal"), ({
  requireCan: async (action: Action) => {
    if (!can(role, action)) notFound();
    return { id: "owner1", actor: actorOf("owner1"), email: "octocat@example.test", role, sessionId: "s1" };
  },
}));
mockModule(import.meta.resolve("../../../../services"), ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
  tasks: async () => ({
    start: async (task: string, args: unknown[], key: string) => {
      started.push({ task, args, key });
      return { runId: "trn-1" };
    },
  }),
}));

const { configureWebhook, webhookRunOf } = await import("./actions");

const press = (rotate: boolean, requestId = randomUUID()) => {
  const form = new FormData();
  form.set("requestId", requestId);
  form.set("rotate", String(rotate));
  return form;
};

describeDb("the GitHub App page's webhook actions", () => {
  let pg: TestDatabase;
  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 2);
  });
  beforeEach(() => {
    role = "owner";
    started.length = 0;
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("a press starts the task under its request id, which the task records its result under, and the page reads that result back", async () => {
    const requestId = randomUUID();
    expect(await configureWebhook({ kind: "idle" }, press(true, requestId))).toEqual({ kind: "started", rotate: true, requestId });
    expect(started).toEqual([{ task: "configureWebhook", args: [{ requestId }], key: `configureWebhook:${requestId}` }]);
    expect(await webhookRunOf(requestId), "no result while the run is under way").toBeNull();
    await recordWebhookRun(database!.db, randomUUID(), { outcome: "configured" });
    expect(await webhookRunOf(requestId), "another press's result is not this one's").toBeNull();
    await recordWebhookRun(database!.db, requestId, { outcome: "failed", detail: "GitHub answered 502" });
    expect(await webhookRunOf(requestId)).toEqual({ outcome: "failed", detail: "GitHub answered 502" });
  });

  test("a member is refused with a 404 before anything starts or is read", async () => {
    role = "member";
    await expect(configureWebhook({ kind: "idle" }, press(false))).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    await expect(webhookRunOf(randomUUID())).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(started).toEqual([]);
  });
});
