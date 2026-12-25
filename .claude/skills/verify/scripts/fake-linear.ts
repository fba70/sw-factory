import { RepoFullName } from "@factory/core";
import { createDatabase, seedRepo } from "@factory/db";
import { FakeLinear } from "@factory/testing";
import { runEnv, serveOn } from "./run";

export interface ServedLinear {
  fake: FakeLinear;
  deliver: (payload: Record<string, unknown>, delivery?: string) => Promise<Response>;
  stop: () => Promise<void>;
}

export async function serveFakeLinear(apiKey: string): Promise<ServedLinear> {
  const env = runEnv();
  const base = env.FACTORY_LOCAL_LINEAR_API_URL;
  if (!base) throw new Error("the run has no FACTORY_LOCAL_LINEAR_API_URL; restart it with this checkout's up.ts");
  const fake = new FakeLinear(apiKey);
  const server = await serveOn(Number(new URL(base).port), async (request) => {
    return fake.fetch(request.url, { method: request.method, headers: request.headers, body: await request.text() });
  });
  const deliver = async (payload: Record<string, unknown>, delivery?: string) => {
    const { headers, body } = fake.sign(payload, delivery);
    return fetch(new URL("/api/linear/webhook", env.VERIFY_BASE_URL), { method: "POST", headers, body });
  };
  return { fake, deliver, stop: server.stop };
}

export async function seedEnabledRepo(fullName: string): Promise<void> {
  const database = createDatabase(runEnv().DATABASE_URL_UNPOOLED ?? "", 1);
  try {
    await seedRepo(database.db, RepoFullName.parse(fullName));
  } finally {
    await database.end();
  }
}
