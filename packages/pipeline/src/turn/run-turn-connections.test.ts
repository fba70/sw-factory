import { setTimeout as sleep } from "node:timers/promises";
import { actorOf, SandboxId, type TurnId } from "@factory/core";
import { attemptStream, deleteConnection, saveConnection, unsealConnection, insertEvents, loadTurnProgress, readStream, requestTurn, revivePr, schema, turnIdOf } from "@factory/db";
import { spentAuth, StoredTurnInput, turnPaths } from "@factory/driver/host";
import { turnRequested } from "@factory/events";
import type { SandboxApi } from "@factory/sandbox";
import { describeDb, FAKE_ACP_AGENT, filesUnder, GitHttpRepo, NO_LIMIT, RUN_TS_SHELL, runSync } from "@factory/testing";
import { describe, expect, test } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import type { CrashHook } from "./crash";
import type { TurnDeps } from "./deps";
import { jobPolicy, turnCredential } from "./connection";
import { api, attemptFacts, Crash, LLM_KEY, pg, REPO_ROOT, run, runTurn, scenario, settleScratchPr, setUpRunTurn, spawns, throwOnNthHit, TIMEOUT } from "./run-turn-harness";

describeDb("runTurn, its base refresh and its agent's connection", () => {
  setUpRunTurn();

  describe("a conflict turn's refresh_base", () => {
    async function conflictTurn(over: Partial<TurnDeps> = {}) {
      const from = new GitHttpRepo("refreshed", { "README.md": "hello\n" });
      const url = new URL(from.cloneUrl);
      url.username = "";
      url.password = "";
      const s = await scenario({ source: { mode: "clone", access: async () => ({ kind: "granted" }), mint: async () => ({ cloneUrl: url.toString(), token: from.token, revoke: async () => {} }) }, ...over });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-first"))).outcome).toBe("done");
      const turn = turnIdOf(s.claimed.job, s.claimed.attempt, 2);
      const cause = { kind: "conflict", head: "c".repeat(40), round: 1 } as const;
      await pg.db.transaction((tx) =>
        insertEvents(tx, attemptStream(s.claimed.job, s.claimed.attempt), [
          { type: turnRequested, source: "test", payload: { turn_id: turn, n: 2, kind: "conflict", prompt: "Merge main", model: null, cause }, idempotencyKey: `turn-requested:${turn}` },
        ]),
      );
      const key = (await loadTurnProgress(pg.db, turn)).job.key;
      const checkout = `${api.root}/workspace/${key}`;
      const originMain = () => runSync(["git", "-C", checkout, "rev-parse", "refs/remotes/origin/main"]).stdout.toString().trim();
      return { s, from, turn, key, checkout, originMain };
    }

    test(
      "fetches main into origin/main through root's own mirror, so the checkout's own config cannot redirect the token",
      async () => {
        const c = await conflictTurn();
        try {
          const main = c.from.commit({ "MAIN.md": "main moved\n" });
          const elsewhere = `http://127.0.0.1:9/elsewhere.git`;
          runSync(["git", "-C", c.checkout, "config", `url.${elsewhere}.insteadOf`, new URL(c.from.cloneUrl).origin]);
          runSync(["git", "-C", c.checkout, "config", "http.proxy", "http://127.0.0.1:9"]);
          expect((await runTurn(c.s.deps, c.turn, run("trn-conflict"))).outcome).toBe("done");
          expect((await loadTurnProgress(pg.db, c.turn)).turn.baseRefresh).toEqual({ sha: main });
          expect(c.originMain()).toBe(main);
          const input = StoredTurnInput.parse(JSON.parse(readFileSync(turnPaths(`${api.root}/factory`, c.turn).input, "utf8")));
          expect(input.prompt, "the prompt names the main it fetched").toContain(`origin/main is at ${main}.`);
        } finally {
          c.from.dispose();
        }
      },
      TIMEOUT,
    );

    test(
      "a token trace left by refresh_base ends the turn failed_start",
      async () => {
        const c = await conflictTurn();
        try {
          c.from.commit({ "MAIN.md": "main moved\n" });
          writeFileSync(`${api.root}/workspace/.leak-${c.key}`, `token=${c.from.token}\n`);
          expect(await runTurn(c.s.deps, c.turn, run("trn-conflict"))).toEqual({ turnId: c.turn, outcome: "failed_start" });
          expect((await loadTurnProgress(pg.db, c.turn)).turn.baseRefresh, "no base recorded").toBeNull();
          expect(existsSync(c.checkout), "the checkout that held the token is gone").toBe(false);
          expect(spawns(c.s), "the conflict turn's agent never started").toBe(1);
        } finally {
          rmSync(`${api.root}/workspace/.leak-${c.key}`, { force: true });
          c.from.dispose();
        }
      },
      TIMEOUT,
    );

    const holdingToken = (token: string) =>
      [`${api.root}/workspace`, `${api.root}/factory`].flatMap((dir) =>
        [...filesUnder(dir)].map((path) => `${dir}/${path}`).filter((path) => readFileSync(path).includes(token)),
      );

    test.each(["a symlink to a root file", "a directory"] as const)(
      "%s the agent planted at the workspace lock path neither redirects root's writes nor strands the token",
      async (planted) => {
        const c = await conflictTurn();
        const lock = `${api.root}/workspace/.${c.key}.prepare`;
        const victim = `${api.root}/victim-${c.key}`;
        try {
          const main = c.from.commit({ "MAIN.md": "main moved\n" });
          writeFileSync(victim, "root's file\n");
          if (planted === "a directory") mkdirSync(lock);
          else symlinkSync(victim, lock);
          mkdirSync(`${api.root}/workspace/.${c.key}.refresh`, { recursive: true });
          expect((await runTurn(c.s.deps, c.turn, run("trn-conflict", true))).outcome).toBe("done");
          expect(readFileSync(victim, "utf8"), "the symlink's target is untouched").toBe("root's file\n");
          expect((await loadTurnProgress(pg.db, c.turn)).turn.baseRefresh).toEqual({ sha: main });
          expect(holdingToken(c.from.token), "files holding the token").toEqual([]);
        } finally {
          rmSync(lock, { recursive: true, force: true });
          rmSync(`${api.root}/workspace/.${c.key}.refresh`, { recursive: true, force: true });
          c.from.dispose();
        }
      },
      TIMEOUT,
    );

    test(
      "a command the checkout's config starts during the agent's fetch does not run, and a child it leaves holds no lock",
      async () => {
        const c = await conflictTurn();
        const ran = `${api.root}/ran-${c.key}`;
        const spawn = `${api.root}/spawn-${c.key}.sh`;
        try {
          const main = c.from.commit({ "MAIN.md": "main moved\n" });
          writeFileSync(spawn, `#!/bin/sh\necho ran >> '${ran}'\n(perl -e 'sleep 300' ${c.key} >/dev/null 2>&1 &)\nexit 0\n`, { mode: 0o755 });
          writeFileSync(`${c.checkout}/.git/objects/info/alternates`, `${c.from.dir}/refreshed.git/objects\n`);
          runSync(["git", "-C", c.checkout, "config", "core.alternateRefsCommand", spawn]);
          expect((await runTurn(c.s.deps, c.turn, run("trn-conflict"))).outcome).toBe("done");
          expect((await loadTurnProgress(pg.db, c.turn)).turn.baseRefresh).toEqual({ sha: main });
          expect(existsSync(ran), "the checkout's alternateRefsCommand never ran").toBe(false);
          const lock = `${api.root}/factory/git/${c.key}.lock`;
          const tryLock = `use Fcntl ":flock"; open(my $f, ">>", $ARGV[0]) or die; exit(flock($f, LOCK_EX | LOCK_NB) ? 0 : 1)`;
          expect(runSync(["perl", "-e", tryLock, lock]).exitCode, "the job's lock is free").toBe(0);
        } finally {
          runSync(["pkill", "-f", `sleep 300.* ${c.key}`]);
          c.from.dispose();
        }
      },
      TIMEOUT,
    );

    test(
      "a fetch that fails on the last attempt ends the turn failed_start and leaves no token file behind",
      async () => {
        const c = await conflictTurn();
        try {
          c.s.deps.source = { mode: "clone", access: async () => ({ kind: "granted" }), mint: async () => ({ cloneUrl: "http://127.0.0.1:9/gone.git", token: c.from.token, revoke: async () => {} }) };
          expect(await runTurn(c.s.deps, c.turn, run("trn-conflict", true))).toEqual({ turnId: c.turn, outcome: "failed_start" });
          expect(holdingToken(c.from.token), "files holding the token").toEqual([]);
        } finally {
          c.from.dispose();
        }
      },
      TIMEOUT,
    );

    test(
      "the agent's user takes main from a bundle with auto gc off, so a checkout set to gc at once loses nothing it holds",
      async () => {
        const c = await conflictTurn();
        try {
          const main = c.from.commit({ "MAIN.md": "main moved\n" });
          const git = (...args: string[]) => runSync(["git", "-C", c.checkout, ...args]).stdout.toString().trim();
          for (const [key, value] of [["gc.auto", "1"], ["gc.autoDetach", "false"], ["maintenance.autoDetach", "false"], ["gc.pruneExpire", "now"]] as const) git("config", key, value);
          const dangling = runSync(["bash", "-c", `cd '${c.checkout}' && n=0; for i in $(seq 1 6000); do s=$(echo "loose $i" | git hash-object -w --stdin); case $s in 17*) n=$((n+1)); [ $n -ge 3 ] && { echo $s; exit 0; };; esac; done; exit 1`]).stdout.toString().trim();
          expect(dangling, "three loose objects in objects/17, past what gc --auto allows at gc.auto=1").toMatch(/^17/);
          expect((await runTurn(c.s.deps, c.turn, run("trn-conflict"))).outcome).toBe("done");
          expect(c.originMain()).toBe(main);
          expect(runSync(["git", "-C", c.checkout, "cat-file", "-e", dangling]).exitCode, "no gc ran in the checkout").toBe(0);
          expect(runSync(["git", "-C", c.checkout, "cat-file", "-e", "HEAD"]).exitCode).toBe(0);
        } finally {
          c.from.dispose();
        }
      },
      TIMEOUT,
    );

    test(
      "a run that dies after the fetch fetches again, and records the main the checkout then holds",
      async () => {
        const crash = throwOnNthHit("after-refresh-fetch", 1);
        const c = await conflictTurn({ crash: crash.hook });
        try {
          const first = c.from.commit({ "MAIN.md": "main moved\n" });
          await expect(runTurn(c.s.deps, c.turn, run("trn-conflict"))).rejects.toBeInstanceOf(Crash);
          expect(c.originMain()).toBe(first);
          const newer = c.from.commit({ "MAIN.md": "main moved again\n" });
          expect((await runTurn(c.s.deps, c.turn, run("trn-conflict"))).outcome).toBe("done");
          expect((await attemptFacts(c.s, "base.refreshed")).map((e) => e.payload)).toEqual([{ turn_id: c.turn, base_sha: newer }]);
          expect(c.originMain()).toBe(newer);
        } finally {
          c.from.dispose();
        }
      },
      TIMEOUT,
    );
  });

  test(
    "revivePr after a dispatch runTurn never recorded starts generation 2, not runTurn's key that the platform would map back to its run",
    async () => {
      const s = await scenario({ crash: throwOnNthHit("after-pr-start", 1).hook });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-last", true))).rejects.toBeInstanceOf(Crash);
      expect(await revivePr(pg.db, s.deps.tasks, s.claimed.turn)).toEqual({ dispatched: 2, runId: "trn-2" });
      expect(s.deps.tasks.starts.filter((start) => start.task === "openPr").map((start) => start.key)).toEqual([`openPr:${s.claimed.turn}`, `openPr:${s.claimed.turn}:2`]);
      expect((await attemptFacts(s, "pr.dispatched")).map((e) => e.payload)).toMatchObject([{ run_id: "trn-2", generation: 2 }]);
    },
    TIMEOUT,
  );
  describe("a job's harness and model", () => {
    const CODEX_FIXTURE = `${REPO_ROOT}packages/testing/fixtures/acp/codex-fake-login.acp.jsonl`;
    const inputOf = (turn: TurnId) => StoredTurnInput.parse(JSON.parse(readFileSync(turnPaths(`${api.root}/factory`, turn).input, "utf8")));
    const signIn = (authFile: string) => saveConnection(pg.db, LLM_KEY, "codex", { method: "subscription", authFile, signedInAt: new Date() }, actorOf("owner"));
    const codexAgent = (script: string, delayMs = 0) => ({
      FACTORY_AGENT_COMMAND: JSON.stringify(["bash", "-c", `${script}; FAKE_ACP_DELAY_MS=${delayMs} exec ${RUN_TS_SHELL} '${FAKE_ACP_AGENT}' '${CODEX_FIXTURE}'`]),
      FACTORY_AGENT_USER: "",
      FACTORY_WORKSPACE_ROOT: `${api.root}/workspace`,
      FACTORY_CREDS_ROOT: `${api.root}/factory/creds`,
    });

    test(
      "a reactor turn uses the job's model, and a turn that asks for its own model keeps it",
      async () => {
        const s = await scenario({}, { claim: { model: "claude-opus-5-5" } });
        expect((await runTurn(s.deps, s.claimed.turn, run("trn-m1"))).outcome).toBe("done");
        await settleScratchPr(s.claimed);
        const models: (string | null)[] = [inputOf(s.claimed.turn).model];
        for (const [round, model] of [null, "claude-haiku-5-5"].entries()) {
          const p = await loadTurnProgress(pg.db, s.claimed.turn);
          const reactor = { kind: "ci_fix", cause: { kind: "ci_fix", head: String(round + 1).repeat(40), round: round + 1 }, prompt: "fix the checks", model, resume: "previous" } as const;
          const requested = await pg.db.transaction((tx) => requestTurn(tx, { job: p.job, attempt: { n: p.attempt, version: p.attemptVersion } }, reactor, NO_LIMIT));
          if (requested.kind !== "requested") throw new Error(`expected requested, got ${requested.kind}`);
          await runTurn(s.deps, requested.turn, run(`trn-m-${model}`));
          await settleScratchPr({ ...s.claimed, turn: requested.turn });
          models.push(inputOf(requested.turn).model);
        }
        expect(models).toEqual(["claude-opus-5-5", "claude-opus-5-5", "claude-haiku-5-5"]);
      },
      TIMEOUT,
    );

    test(
      "a harness with no connection ends not_connected with no sandbox",
      async () => {
        await deleteConnection(pg.db, "codex");
        const s = await scenario({ gateway: { key: null } }, { claim: { harness: "codex" } });
        const created = api.created.length;
        expect(await runTurn(s.deps, s.claimed.turn, run("trn-nc"))).toEqual({ turnId: s.claimed.turn, outcome: "failed_not_connected" });
        expect(api.created.length - created, "no sandbox").toBe(0);
        const [job] = await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, s.claimed.job));
        expect(job).toMatchObject({ harness: "codex", stage: "failed", stageEventId: `turn_failed:${s.claimed.turn}` });
      },
      TIMEOUT,
    );

    test(
      "the job sandbox lists the harness's hosts",
      async () => {
        await saveConnection(pg.db, LLM_KEY, "codex", { method: "api_key", apiKey: "sk-test-p4-5-00000000000" }, actorOf("owner"));
        const base = { type: "allow-list", hosts: ["factory.test", "github.com"] } as const;
        const policies: unknown[] = [];
        const counting = new Proxy(api as unknown as SandboxApi, {
          get: (target, key, receiver) => {
            const value = Reflect.get(target, key, receiver) as unknown;
            if (key !== "create" || typeof value !== "function") return typeof value === "function" ? value.bind(target) : value;
            return (input: { networkPolicy?: unknown }, ...rest: unknown[]) => {
              policies.push(input.networkPolicy);
              return (value as (...args: unknown[]) => unknown).call(target, input, ...rest);
            };
          },
        });
        const s = await scenario({ networkPolicy: base, sandboxEnv: codexAgent("true") }, { claim: { harness: "codex" }, sandboxApi: counting });
        await runTurn(s.deps, s.claimed.turn, run("trn-egress"));
        expect(policies, "the base hosts and the API key's host, fixed at create").toEqual([{ type: "allow-list", hosts: ["factory.test", "github.com", "api.openai.com", "chatgpt.com"] }]);
        expect(inputOf(s.claimed.turn)).toMatchObject({ harness: "codex", auth: spentAuth({ kind: "api_key", value: "sk-test-p4-5-00000000000" }) });
      },
      TIMEOUT,
    );

    describe("Claude on a stored credential", () => {
      const TOKEN = `sk-ant-oat01-${"Rt_7-".repeat(16)}`;
      const saveToken = () => saveConnection(pg.db, LLM_KEY, "claude", { method: "subscription", oauthToken: TOKEN }, actorOf("owner"));
      const withoutClaude = async (body: () => Promise<void>) => {
        try {
          await body();
        } finally {
          await deleteConnection(pg.db, "claude");
        }
      };

      test("the job policy opens api.anthropic.com for a stored token or key, and nothing beyond the base for the gateway", () =>
        withoutClaude(async () => {
          const s = await scenario({ networkPolicy: { type: "allow-list", hosts: ["github.com"] } });
          const p = await loadTurnProgress(pg.db, s.claimed.turn);
          expect(await jobPolicy(s.deps, p)).toEqual({ kind: "ready", policy: { type: "allow-list", hosts: ["github.com", "ai-gateway.vercel.sh"], headers: { "ai-gateway.vercel.sh": { authorization: "Bearer vck_test" } } }, credential: "gateway" });
          await saveToken();
          expect(await jobPolicy(s.deps, p)).toEqual({ kind: "ready", policy: { type: "allow-list", hosts: ["github.com", "api.anthropic.com"] }, credential: "subscription" });
          await saveConnection(pg.db, LLM_KEY, "claude", { method: "api_key", apiKey: "sk-ant-api03-test-000000000000" }, actorOf("owner"));
          expect(await jobPolicy(s.deps, p)).toEqual({ kind: "ready", policy: { type: "allow-list", hosts: ["github.com", "api.anthropic.com"] }, credential: "api_key" });
        }));

      test("a token saved after the sandbox was built for the gateway leaves the attempt on the gateway", () =>
        withoutClaude(async () => {
          const s = await scenario();
          await saveToken();
          const p = await loadTurnProgress(pg.db, s.claimed.turn);
          const proxied = await turnCredential(s.deps, { ...p, sandbox: { state: "attached", name: "fx-a", sandboxId: SandboxId.parse("sbx-gateway"), credential: "gateway" } });
          expect(proxied).toMatchObject({ kind: "ready", source: "gateway", auth: { kind: "gateway" } });
          const direct = await turnCredential(s.deps, { ...p, sandbox: { state: "attached", name: "fx-a", sandboxId: SandboxId.parse("sbx-direct"), credential: "api_key" } });
          expect(direct, "a token and a key reach the same host").toMatchObject({ kind: "ready", source: "subscription", auth: { kind: "oauth_token", value: TOKEN } });
        }));

      test(
        "a subscription turn hands the agent the token, records its credential, and is not metered",
        () =>
          withoutClaude(async () => {
            await saveToken();
            const s = await scenario({ networkPolicy: { type: "allow-list", hosts: ["factory.test"] } });
            expect((await runTurn(s.deps, s.claimed.turn, run("trn-sub"))).outcome).toBe("done");
            expect(inputOf(s.claimed.turn)).toMatchObject({ harness: "claude", auth: spentAuth({ kind: "oauth_token", value: TOKEN }) });
            const facts = await readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt));
            expect(facts.find((e) => e.type === "sandbox.attached")?.payload).toMatchObject({ credential: "subscription" });
            expect(facts.find((e) => e.type === "turn.started")?.payload).toMatchObject({ credential: "subscription" });
            expect(facts.find((e) => e.type === "turn.ended")?.payload).toMatchObject({ outcome: "done", cost_usd: null });
            const [turn] = await pg.db.select().from(schema.turns).where(eq(schema.turns.id, s.claimed.turn));
            expect(turn).toMatchObject({ credential: "subscription", costUsd: null });
          }),
        TIMEOUT,
      );
    });

    test(
      "write-back re-seals a changed login file and skips it when the row changed meanwhile",
      async () => {
        const refreshed = `${api.root}/refreshed-${randomUUID()}.json`;
        writeFileSync(refreshed, JSON.stringify({ tokens: { refresh_token: `rt-refreshed-${randomUUID()}` } }));
        const agent = codexAgent(`cp '${refreshed}' "$CODEX_HOME/auth.json"`);

        await signIn(JSON.stringify({ tokens: { refresh_token: "rt-original-000000000000" } }));
        const s = await scenario({ sandboxEnv: agent }, { claim: { harness: "codex" } });
        expect((await runTurn(s.deps, s.claimed.turn, run("trn-wb"))).outcome).toBe("failed_start");
        expect(inputOf(s.claimed.turn).auth).toEqual(spentAuth({ kind: "file", text: JSON.stringify({ tokens: { refresh_token: "rt-original-000000000000" } }) }));
        expect((await unsealConnection(pg.db, LLM_KEY, "codex"))?.secret, "the refreshed file is sealed back").toEqual({ method: "subscription", authFile: readFileSync(refreshed, "utf8") });

        await signIn(JSON.stringify({ tokens: { refresh_token: "rt-before-resign-00000000" } }));
        const newer = JSON.stringify({ tokens: { refresh_token: "rt-newer-sign-in-0000000" } });
        const resign: CrashHook = async (at) => {
          if (at === "after-finished-ingested") await signIn(newer);
        };
        const raced = await scenario({ sandboxEnv: agent, crash: resign }, { claim: { harness: "codex" } });
        expect((await runTurn(raced.deps, raced.claimed.turn, run("trn-wb-raced"))).outcome).toBe("failed_start");
        expect((await unsealConnection(pg.db, LLM_KEY, "codex"))?.secret, "a newer sign-in is kept").toEqual({ method: "subscription", authFile: newer });
      },
      TIMEOUT,
    );

    test(
      "a turn that ends lost while the sandbox is attached still seals the refreshed login file back",
      async () => {
        const refreshed = `${api.root}/refreshed-${randomUUID()}.json`;
        const copied = `${refreshed}.copied`;
        writeFileSync(refreshed, JSON.stringify({ tokens: { refresh_token: `rt-refreshed-${randomUUID()}` } }));
        await signIn(JSON.stringify({ tokens: { refresh_token: "rt-original-lost-00000000" } }));
        let killed = false;
        const killDriver: CrashHook = async (at) => {
          if (at !== "ingest-after-commit" || killed) return;
          killed = true;
          while (!existsSync(copied)) await sleep(10);
          const owner = JSON.parse(readFileSync(`${api.root}/factory/turns/${s.claimed.turn}/owner.json`, "utf8")) as { pid: number };
          process.kill(owner.pid, "SIGKILL");
        };
        const s = await scenario({ sandboxEnv: codexAgent(`cp '${refreshed}' "$CODEX_HOME/auth.json" && touch '${copied}'`, 1000), crash: killDriver }, { claim: { harness: "codex" } });
        expect(await runTurn(s.deps, s.claimed.turn, run("trn-wb-lost"))).toEqual({ turnId: s.claimed.turn, outcome: "failed_lost" });
        expect(killed).toBe(true);
        expect((await unsealConnection(pg.db, LLM_KEY, "codex"))?.secret, "the refreshed file is sealed back").toEqual({ method: "subscription", authFile: readFileSync(refreshed, "utf8") });
      },
      TIMEOUT,
    );
  });
});
