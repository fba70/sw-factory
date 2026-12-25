import type { ConnectionMethod, CredentialSource, HarnessId, TurnProgress } from "@factory/core";
import type { NetworkPolicy } from "@factory/sandbox";
import { describe, expect, test } from "@factory/testing/test";
import { jobPolicy, turnCredential } from "./connection";
import type { TurnDeps } from "./deps";

const KEY = "vck_not-a-real-key";
const HOST = "ai-gateway.vercel.sh";
const BASE: NetworkPolicy = { type: "allow-list", hosts: ["github.com"] };

const depsOf = ({ key, stored = null, policy = BASE }: { key: string | null; stored?: ConnectionMethod | null; policy?: NetworkPolicy }) =>
  ({
    gateway: { key },
    networkPolicy: policy,
    log: () => {},
    connections: {
      method: async () => stored,
      open: async () => (stored === null ? null : { secret: { method: "api_key", apiKey: "sk-not-a-real-key" }, updatedAt: new Date(0) }) as Awaited<ReturnType<TurnDeps["connections"]["open"]>>,
    },
  }) as unknown as TurnDeps;

const progressOf = (harness: HarnessId, sandbox: CredentialSource | null = null) =>
  ({ job: { harness }, turn: { id: "turn_x" }, setup: { state: "none" }, sandbox: sandbox === null ? { state: "none" } : { state: "attached", credential: sandbox } }) as unknown as TurnProgress;

describe("a job on AI Gateway", () => {
  test("the key is only in the policy's header for the gateway's host, and the turn's credential holds none of it", async () => {
    for (const harness of ["claude", "codex"] as const) {
      const deps = depsOf({ key: KEY });
      expect(await jobPolicy(deps, progressOf(harness)), harness).toEqual({
        kind: "ready",
        credential: "gateway",
        policy: { type: "allow-list", hosts: ["github.com", HOST], headers: { [HOST]: { authorization: `Bearer ${KEY}` } } },
      });
      expect(await turnCredential(deps, progressOf(harness, "gateway")), harness).toEqual({ kind: "ready", source: "gateway", auth: { kind: "gateway" }, loginSignedInAt: null });
    }
  });

  test("a job on a saved connection reaches its provider alone, with no gateway host and no header", async () => {
    const deps = depsOf({ key: KEY, stored: "api_key" });
    expect(await jobPolicy(deps, progressOf("claude"))).toEqual({ kind: "ready", credential: "api_key", policy: { type: "allow-list", hosts: ["github.com", "api.anthropic.com"] } });
    expect(await turnCredential(deps, progressOf("claude", "api_key"))).toMatchObject({ kind: "ready", source: "api_key", auth: { kind: "api_key", value: "sk-not-a-real-key" } });
  });

  test("without a key and without a connection the job is not connected, for its sandbox and for its turn", async () => {
    for (const harness of ["claude", "codex"] as const) {
      const deps = depsOf({ key: null });
      expect(await jobPolicy(deps, progressOf(harness)), harness).toEqual({ kind: "not_connected" });
      expect(await turnCredential(deps, progressOf(harness, "gateway")), harness).toEqual({ kind: "not_connected" });
    }
  });
});
