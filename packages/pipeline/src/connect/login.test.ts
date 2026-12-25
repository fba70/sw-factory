import { actorOf, done, LOGIN_TIMINGS, oneSlice, ProvisionHash, type SliceEnd } from "@factory/core";
import { cancelLogin, createDatabase, type Database, getLogin, listConnections, openLogin, schema, sealingKeysFrom, unsealConnection } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { type SandboxApi, SandboxClient } from "@factory/sandbox";
import { describeDb, freshDatabase, LocalSandboxApi, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, test } from "@factory/testing/test";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { driveSlices, noTime } from "../slice-harness";
import { connectLogin, type LoginDeps, type LoginOutcome } from "./login";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
const PROMPT = "Follow these steps to sign in:\n1. Open this link\n   https://auth.openai.com/codex/device\n2. Enter this one-time code\n   KQ7M-W2PDX\n";
const AUTH_FILE = '{"tokens":{"access_token":"codex-session-for-the-local-sandbox"}}';
const TIMEOUT = 60_000;

/** A sandbox on this machine whose sign-in CLI prints `printed`, then waits until the test tells it how to end. */
function world({ printed = PROMPT, statusOf }: { printed?: string; statusOf?: () => string } = {}) {
  const api = new LocalSandboxApi();
  const [loginFile, ending, runs] = [`${api.root}/auth.json`, `${api.root}/ending`, `${api.root}/cli-runs`];
  const terminated: string[] = [];
  let failing: Error | null = null;
  const seam = Object.assign(Object.create(api) as LocalSandboxApi, {
    exec: (...args: Parameters<LocalSandboxApi["exec"]>) => (failing ? Promise.reject(failing) : api.exec(...args)),
    get: async (id: string) => (statusOf ? { ...(await api.get(id)), status: statusOf() } : api.get(id)),
    terminate: async (id: string) => {
      terminated.push(id);
      await api.terminate(id);
    },
  });
  const command = [`echo run >> '${runs}'`, `cat <<'PROMPT' >&2`, `${printed}PROMPT`, `for i in $(seq 1 600); do [ -e '${ending}' ] && . '${ending}'; sleep 0.05; done`].join("\n");
  return {
    api,
    terminated,
    sandboxes: new SandboxClient(seam as unknown as SandboxApi, { pollMs: 5 }),
    local: { root: `${api.root}/factory`, command, loginFile },
    signIn: () => writeFileSync(loginFile, AUTH_FILE),
    exit: (code: number, line = "") => {
      writeFileSync(`${ending}.tmp`, `${line ? `echo '${line}' >&2; ` : ""}exit ${code}\n`);
      writeFileSync(ending, readFileSync(`${ending}.tmp`));
    },
    fail: (error: Error | null) => {
      failing = error;
    },
    cliRuns: () => (existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").length : 0),
    close: () => {
      writeFileSync(ending, "exit 9\n");
      api.dispose();
    },
  };
}
type World = ReturnType<typeof world>;

const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 600; i++) {
    if (await check()) return;
    await sleep(25);
  }
  throw new Error("timed out waiting");
};

describeDb("connectLogin", () => {
  let pg: TestDatabase;
  let database: Database;
  const worlds: World[] = [];
  const open = (options?: Parameters<typeof world>[0]) => {
    const w = world(options);
    worlds.push(w);
    return w;
  };

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 4);
  });
  beforeEach(async () => {
    await database.db.delete(schema.connectionLogins);
    await database.db.delete(schema.connections);
  });
  afterAll(async () => {
    for (const w of worlds) w.close();
    await database?.end();
    await pg?.drop();
  });

  const depsOf = (w: World, over: Partial<LoginDeps> = {}): LoginDeps => ({
    db: database.db,
    keys,
    sandboxes: w.sandboxes,
    provisionHash: ProvisionHash.parse("a".repeat(64)),
    slice: oneSlice,
    clock: () => new Date(),
    pollMs: 20,
    local: w.local,
    log: () => {},
    ...over,
  });
  const inputOf = (login: string) => ({ login, provider: "codex", actor: actorOf("owner") }) as const;
  const openRow = async () => (await openLogin(database.db, "codex", randomUUID(), new Date())).login.id;

  async function start(w: World, over: Partial<LoginDeps> = {}) {
    const id = await openRow();
    const run = driveSlices(() => connectLogin(depsOf(w, over), inputOf(id)));
    run.catch(() => {});
    return { id, run };
  }
  const stateOf = async (id: string) => (await getLogin(database.db, id))?.state;
  const waiting = (id: string) => until(async () => (await stateOf(id)) === "waiting");

  test(
    "the sandbox is terminated on approve, fail, cancel and a thrown error",
    async () => {
      const approve = open();
      const approving = await start(approve);
      await waiting(approving.id);
      const [sandbox] = approve.api.created;
      expect(await getLogin(database.db, approving.id)).toMatchObject({ url: "https://auth.openai.com/codex/device", userCode: "KQ7M-W2PDX", sandboxId: sandbox });
      approve.signIn();
      approve.exit(0);
      expect(await approving.run).toBe("approved");
      expect(approve.terminated, "approve").toEqual([sandbox!]);
      expect(await listConnections(database.db)).toMatchObject([{ provider: "codex", method: "subscription", hint: expect.stringMatching(/^signed in \d{4}-\d{2}-\d{2}$/) }]);
      expect((await unsealConnection(database.db, keys, "codex"))?.secret).toEqual({ method: "subscription", authFile: AUTH_FILE });

      const fail = open();
      const failing = await start(fail);
      await waiting(failing.id);
      fail.exit(1, "Error: device authorization denied");
      expect(await failing.run).toBe("failed");
      expect(fail.terminated, "fail").toEqual(fail.api.created);
      expect(await getLogin(database.db, failing.id)).toMatchObject({ state: "failed", error: "Error: device authorization denied" });

      const cancel = open();
      const cancelling = await start(cancel);
      await waiting(cancelling.id);
      expect(await cancelLogin(database.db, cancelling.id)).toBe(true);
      expect(await cancelling.run).toBe("cancelled");
      expect(cancel.terminated, "cancel").toEqual(cancel.api.created);
      expect(await stateOf(cancelling.id)).toBe("cancelled");

      const thrown = open();
      const throwing = await start(thrown, { clock: () => { throw new Error("no clock"); } });
      await expect(throwing.run).rejects.toThrow("no clock");
      expect(thrown.terminated, "thrown").toEqual(thrown.api.created);
      expect(await stateOf(throwing.id)).toBe("failed");
    },
    TIMEOUT,
  );

  test(
    "a sign-in whose every slice is one look keeps one sandbox and one CLI until it is approved",
    async () => {
      const w = open();
      const id = await openRow();
      const deps = depsOf(w, { slice: noTime });
      const slice = () => connectLogin(deps, inputOf(id));
      let pauses = 0;
      let end: SliceEnd<LoginOutcome> = await slice();
      for (; end.kind === "continue" && pauses < 400; end = await slice()) {
        pauses++;
        expect(w.terminated, "a pause keeps the sandbox").toEqual([]);
        if ((await stateOf(id)) === "waiting" && pauses > 5) {
          w.signIn();
          w.exit(0);
        }
        await sleep(25);
      }
      expect(end).toEqual(done("approved"));
      expect(pauses).toBeGreaterThan(5);
      expect(w.api.created).toHaveLength(1);
      expect(w.cliRuns(), "the CLI was started once").toBe(1);
      expect(w.terminated).toEqual(w.api.created);
    },
    TIMEOUT,
  );

  test(
    "a CLI that prints no link fails after its minute, counted from its launch and not from the slice",
    async () => {
      const w = open({ printed: "Starting…\n" });
      const id = await openRow();
      let now = Date.now();
      const deps = depsOf(w, { slice: noTime, clock: () => new Date(now) });
      expect(await connectLogin(deps, inputOf(id))).toMatchObject({ kind: "continue" });
      expect(await stateOf(id)).toBe("starting");
      now += LOGIN_TIMINGS.promptWithinMs;
      const looks = () => connectLogin({ ...deps, slice: oneSlice, clock: () => new Date((now += 5_000)) }, inputOf(id));
      expect(await driveSlices(looks)).toBe("failed");
      expect(await getLogin(database.db, id)).toMatchObject({ error: "The sign-in printed no link." });
      expect(w.terminated).toEqual(w.api.created);
    },
    TIMEOUT,
  );

  test(
    "a sign-in cancelled between two slices ends in the next one, which terminates the sandbox",
    async () => {
      const w = open();
      const id = await openRow();
      const deps = depsOf(w, { slice: noTime });
      expect(await connectLogin(deps, inputOf(id))).toMatchObject({ kind: "continue" });
      expect(w.terminated).toEqual([]);
      await cancelLogin(database.db, id);
      expect(await connectLogin(deps, inputOf(id))).toEqual(done("cancelled"));
      expect(w.terminated).toEqual(w.api.created);
    },
    TIMEOUT,
  );

  test(
    "a sandbox that is gone at the next slice fails the login, and no second sandbox starts",
    async () => {
      const w = open();
      const id = await openRow();
      const deps = depsOf(w, { slice: noTime });
      await connectLogin(deps, inputOf(id));
      await w.api.terminate(w.api.created[0]!);
      expect(await connectLogin(deps, inputOf(id))).toEqual(done("failed"));
      expect(w.api.created).toHaveLength(1);
      expect(await getLogin(database.db, id)).toMatchObject({ state: "failed", error: "The sign-in's sandbox ended early. Start it again." });
    },
    TIMEOUT,
  );

  test(
    "an exit 0 that left no login file fails and saves nothing",
    async () => {
      const w = open();
      const login = await start(w);
      await waiting(login.id);
      w.exit(0);
      expect(await login.run).toBe("failed");
      expect(await listConnections(database.db)).toEqual([]);
    },
    TIMEOUT,
  );

  test("a second press while a login is open returns the open one", async () => {
    const first = await openLogin(database.db, "codex", randomUUID(), new Date());
    const second = await openLogin(database.db, "codex", randomUUID(), new Date());
    expect(first.created).toBe(true);
    expect(second).toEqual({ login: first.login, created: false });
    const stale = await openLogin(database.db, "codex", randomUUID(), new Date(Date.now() + 41 * 60_000));
    expect(stale.created, "a login older than its sandbox's 40 minutes is over").toBe(true);
    expect(await stateOf(first.login.id)).toBe("failed");
  });

  test(
    "after the connection drops, a login file written later is approved, a CLI that exits without one fails, and the link deadline expires it",
    async () => {
      const late = open();
      const approving = await start(late);
      await waiting(approving.id);
      late.fail(new Error("read ECONNRESET"));
      await sleep(150);
      expect(await stateOf(approving.id), "the CLI may still be polling").toBe("waiting");
      expect(late.terminated).toEqual([]);
      late.signIn();
      late.exit(0);
      late.fail(null);
      expect(await approving.run).toBe("approved");
      expect((await unsealConnection(database.db, keys, "codex"))?.secret).toEqual({ method: "subscription", authFile: AUTH_FILE });
      expect(late.terminated).toEqual(late.api.created);

      const gone = open();
      const failing = await start(gone);
      await waiting(failing.id);
      gone.fail(new Error("read ECONNRESET"));
      gone.exit(3);
      await sleep(150);
      gone.fail(null);
      expect(await failing.run).toBe("failed");

      let now = Date.now();
      const silent = open();
      const expiring = await start(silent, { clock: () => new Date(now) });
      await waiting(expiring.id);
      silent.fail(new Error("read ECONNRESET"));
      await sleep(150);
      expect(await stateOf(expiring.id)).toBe("waiting");
      now += 15 * 60_000 + LOGIN_TIMINGS.exitGraceMs;
      expect(await expiring.run).toBe("expired");
      expect(await stateOf(expiring.id)).toBe("expired");
    },
    TIMEOUT,
  );

  test(
    "after the connection drops, a sandbox the platform reports terminated ends the login failed instead of waiting out the link",
    async () => {
      let status = "running";
      const w = open({ statusOf: () => status });
      const login = await start(w);
      await waiting(login.id);
      status = "terminated";
      w.fail(new Error("read ECONNRESET"));
      expect(await login.run).toBe("failed");
      expect(await getLogin(database.db, login.id)).toMatchObject({ state: "failed", error: expect.stringContaining("ECONNRESET") });
    },
    TIMEOUT,
  );

  test("a login that is no longer open starts no sandbox", async () => {
    const w = open();
    const id = await openRow();
    await cancelLogin(database.db, id);
    expect(await connectLogin(depsOf(w), inputOf(id))).toEqual(done("not_open"));
    expect(w.api.created).toEqual([]);
  });
});
