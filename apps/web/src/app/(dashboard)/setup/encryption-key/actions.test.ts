import { type Action, actorOf, can, type Role } from "@factory/core";
import { createDatabase, type Database, keyBackupConfirmedAt, schema } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, mockModule, test } from "@factory/testing/test";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import * as services from "../../../../services";

let role: Role = "owner";
let database: Database | undefined;

mockModule(import.meta.resolve("../../../../principal"), ({
  requireCan: async (action: Action) => {
    if (!can(role, action)) notFound();
    return { id: "owner1", actor: actorOf("owner1"), login: "octocat", role, sessionId: "s1" };
  },
}));
mockModule(import.meta.resolve("../../../../services"), ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
}));
mockModule(import.meta.resolve("next/cache"), ({ revalidatePath: () => {} }));

const { confirmKeyBackupAction } = await import("./actions");

const press = (requestId: string = randomUUID()) => {
  const form = new FormData();
  form.set("requestId", requestId);
  return form;
};

describeDb("the encryption key page's confirmation", () => {
  let pg: TestDatabase;
  const confirmations = () => database!.db.select({ payload: schema.events.payload }).from(schema.events).where(eq(schema.events.type, "key_backup.confirmed"));
  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 2);
    await database.db.insert(schema.users).values({ id: "owner1", name: "Octo Cat", email: "octocat@example.test", githubLogin: "octocat" });
  });
  beforeEach(() => {
    role = "owner";
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("a member is refused with a 404 before anything is written", async () => {
    role = "member";
    await expect(confirmKeyBackupAction({ kind: "idle" }, press())).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(await confirmations()).toEqual([]);
  });

  test("a form without a request id writes nothing", async () => {
    expect(await confirmKeyBackupAction({ kind: "idle" }, new FormData())).toMatchObject({ kind: "error" });
    expect(await keyBackupConfirmedAt(database!.db)).toBeNull();
  });

  test("the owner's press records one confirmation, and a second press writes nothing", async () => {
    const requestId = randomUUID();
    expect(await confirmKeyBackupAction({ kind: "idle" }, press(requestId))).toEqual({ kind: "confirmed" });
    expect(await confirmKeyBackupAction({ kind: "idle" }, press())).toEqual({ kind: "confirmed" });
    expect(await confirmations()).toEqual([{ payload: { by: "user:owner1", request_id: requestId } }]);
    expect(await keyBackupConfirmedAt(database!.db)).toBeInstanceOf(Date);
  });
});
