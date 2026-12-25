import { describe, expect, test } from "@factory/testing/test";
import {
  apiKeyHint,
  checkApiKey,
  checkSetupToken,
  CREDENTIAL_SOURCES,
  type CredentialSource,
  HARNESS_IDS,
  type HarnessId,
  HARNESSES,
  gatewayKeyOf,
  gatewayModel,
  harnessLine,
  LOGIN_PROVIDER_IDS,
  offersModel,
  PROVIDER_IDS,
  resolveHarness,
  setupTokenHint,
  legacySandboxCredential,
  sandboxCredential,
  turnCredentialSource,
} from "./harness";
import { pricedModelOf } from "./llm";

describe("the harness registry", () => {
  test("lists every harness under its own id, and the providers are exactly the harnesses with a connection method", () => {
    expect(Object.keys(HARNESSES)).toEqual([...HARNESS_IDS]);
    for (const id of HARNESS_IDS) expect(HARNESSES[id].id).toBe(id);
    expect(HARNESS_IDS.filter((id) => HARNESSES[id].methods.length > 0)).toEqual([...PROVIDER_IDS]);
  });

  test("the device sign-in providers are exactly the harnesses that sign in on a device", () => {
    expect(HARNESS_IDS.filter((id) => HARNESSES[id].signIn === "device")).toEqual([...LOGIN_PROVIDER_IDS]);
  });

  test("a gateway turn reaches the gateway only, and Claude's own credentials api.anthropic.com only", () => {
    expect(HARNESSES.claude.egress).toEqual({ gateway: ["ai-gateway.vercel.sh"], api_key: ["api.anthropic.com"], subscription: ["api.anthropic.com"] });
    expect(HARNESSES.codex.egress.gateway).toEqual(["ai-gateway.vercel.sh"]);
  });

  test("each harness names its models to the gateway in the way the gateway's catalog for it does", () => {
    expect(gatewayModel("claude", "claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(gatewayModel("codex", "gpt-6.2-sol")).toBe("openai/gpt-6.2-sol");
  });

  test("a blank gateway key counts as none", () => {
    expect(gatewayKeyOf({ AI_GATEWAY_API_KEY: " vck_x\n" })).toBe("vck_x");
    for (const value of [undefined, "", "  "]) expect(gatewayKeyOf({ AI_GATEWAY_API_KEY: value })).toBeNull();
  });

  test("every offered model has a price", () => {
    for (const harness of HARNESS_IDS) for (const { id } of HARNESSES[harness].models) expect(pricedModelOf(id)).toBe(id);
  });

  test("a provider can reach its own hosts for each method, and a device sign-in its login hosts", () => {
    for (const id of PROVIDER_IDS) for (const method of HARNESSES[id].methods) expect(HARNESSES[id].egress[method].length).toBeGreaterThan(0);
    for (const id of LOGIN_PROVIDER_IDS) expect(HARNESSES[id].loginEgress.length).toBeGreaterThan(0);
  });
});

describe("checkApiKey", () => {
  test("trims a pasted key and keeps it whole", () => {
    expect(checkApiKey("codex", "  sk-proj-abcdef123456\n")).toEqual({ kind: "ok", key: "sk-proj-abcdef123456" });
  });

  test.each([
    ["", "Paste a key first."],
    ["   ", "Paste a key first."],
    ["sk-abc def123", "A key has no spaces or line breaks."],
    ["sk-1234", "A key is at least 8 characters."],
    ["k".repeat(513), "A key is at most 512 characters."],
  ])("refuses %p", (raw, reason) => {
    expect(checkApiKey("codex", raw)).toEqual({ kind: "refused", reason });
  });

  test("another provider's key pasted into the Codex card is refused", () => {
    expect(checkApiKey("codex", "xai-abcdef123456")).toEqual({ kind: "refused", reason: "A Codex key starts with sk-" });
  });

  test("the hint holds the last four characters and nothing more of the key", () => {
    expect(apiKeyHint("sk-proj-abcdefgh4f2a")).toBe("key ending 4f2a");
  });
});

describe("a job's harness and model", () => {
  test("a job offers only its harness's listed models, and null is always the default", () => {
    expect(offersModel("codex", "gpt-6.2-sol")).toBe(true);
    expect(offersModel("codex", "claude-opus-5-5")).toBe(false);
    expect(offersModel("codex", null)).toBe(true);
    expect(offersModel("claude", "anything")).toBe(false);
  });

  test("the job page names the harness and the model's label, or Default", () => {
    expect(harnessLine({ harness: "codex", model: "gpt-6.2-sol" })).toBe("Codex · GPT-6.2 Sol");
    expect(harnessLine({ harness: "codex", model: null })).toBe("Codex · Default");
    expect(harnessLine({ harness: "claude", model: "claude-next" }), "a model the list does not know shows its id").toBe("Claude Code · claude-next");
  });
});

describe("resolveHarness", () => {
  const picked = { harness: "claude", model: "claude-opus-5-5" } as const;
  const repo = { harness: "codex", model: "gpt-6.2-sol" } as const;
  const workspace = { harness: "codex", model: null } as const;
  const layers = (p: typeof picked | null, r: typeof repo | null) =>
    [
      { from: "picked", value: p },
      { from: "repo", value: r },
      { from: "workspace", value: workspace },
    ] as const;

  test("the first layer that names a harness wins with its own model and says where it came from", () => {
    expect(resolveHarness(layers(picked, repo))).toEqual({ ...picked, from: "picked" });
    expect(resolveHarness(layers(null, repo))).toEqual({ ...repo, from: "repo" });
    expect(resolveHarness(layers(null, null))).toEqual({ ...workspace, from: "workspace" });
  });

  test("a choice with no model takes it from the first lower layer on the same harness, else the harness default", () => {
    const label = (harness: "codex" | "claude") => [{ from: "label", value: { harness } }, ...layers(null, repo)] as const;
    expect(resolveHarness(label("codex"))).toEqual({ harness: "codex", model: "gpt-6.2-sol", from: "label" });
    expect(resolveHarness(label("claude"))).toEqual({ harness: "claude", model: null, from: "label" });
  });

  test("no layer that names a harness means Claude Code on its default model, from the factory default", () => {
    expect(resolveHarness([{ from: "repo", value: null }])).toEqual({ harness: "claude", model: null, from: "default" });
    expect(resolveHarness([])).toEqual({ harness: "claude", model: null, from: "default" });
  });
});

const TOKEN = `sk-ant-oat01-${"Ab3_-".repeat(20)}`;

describe("checkSetupToken", () => {
  test("trims a pasted token and keeps it whole", () => {
    expect(checkSetupToken(`  ${TOKEN}\n`)).toEqual({ kind: "ok", token: TOKEN });
  });

  test.each([
    ["", "Paste a token first."],
    ["  \n", "Paste a token first."],
    [`${TOKEN.slice(0, 30)} ${TOKEN.slice(30)}`, "A token has no spaces or line breaks."],
    ["sk-ant-oat01-short", "The token is cut short. Copy the whole line that claude setup-token prints."],
    ["sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "That is an Anthropic API key. Save it as an API key, or run claude setup-token for a subscription token."],
    ["sk-proj-abcdefghijklmnopqrstuvwxyz", "A subscription token starts with sk-ant-oat01-. Run claude setup-token and paste the token it prints."],
    [`sk-ant-oat01-${"a".repeat(600)}`, "A token is at most 512 characters."],
  ])("refuses %p", (raw, reason) => {
    expect(checkSetupToken(raw)).toEqual({ kind: "refused", reason });
  });

  test("a subscription token pasted as a Claude key is refused, and a Claude key must be an Anthropic API key", () => {
    expect(checkApiKey("claude", TOKEN)).toEqual({ kind: "refused", reason: "That is a subscription token. Save it as a subscription token instead." });
    expect(checkApiKey("claude", "sk-proj-abcdef123456")).toEqual({ kind: "refused", reason: "A Claude Code key starts with sk-ant-api" });
    expect(checkApiKey("claude", "sk-ant-api03-abcdef123456").kind).toBe("ok");
  });

  test("the hint holds the last four characters and nothing more of the token", () => {
    expect(setupTokenHint(TOKEN)).toBe(`token ending ${TOKEN.slice(-4)}`);
  });
});

describe("turnCredentialSource", () => {
  const stores = [null, "api_key", "subscription"] as const;
  const sandboxes = [null, ...CREDENTIAL_SOURCES] as const;

  const reaches = (harness: HarnessId, source: CredentialSource, sandbox: CredentialSource | null) =>
    sandbox === null || HARNESSES[harness].egress[source].every((host) => HARNESSES[harness].egress[sandbox].includes(host));

  test("a turn runs on the stored connection when its sandbox reaches it, and otherwise on the gateway when its sandbox reaches that", () => {
    for (const harness of HARNESS_IDS)
      for (const stored of stores)
        for (const sandbox of sandboxes) {
          const expected = stored !== null && reaches(harness, stored, sandbox) ? stored : reaches(harness, "gateway", sandbox) ? "gateway" : stored;
          expect(turnCredentialSource(harness, stored, sandbox, true), `${harness}: ${stored} in a ${sandbox} sandbox`).toBe(expected);
        }
  });

  test("a connection saved after the job got a gateway sandbox leaves the job on the gateway, and one removed later leaves it not connected", () => {
    for (const harness of HARNESS_IDS) {
      expect(turnCredentialSource(harness, "subscription", "gateway", true)).toBe("gateway");
      expect(turnCredentialSource(harness, null, "subscription", true)).toBeNull();
    }
  });

  test("without a gateway key a turn has its stored connection or nothing, whatever its sandbox reaches", () => {
    for (const harness of HARNESS_IDS)
      for (const stored of stores)
        for (const sandbox of sandboxes) expect(turnCredentialSource(harness, stored, sandbox, false), `${harness}: ${stored} in a ${sandbox} sandbox`).toBe(stored);
  });
});

describe("sandboxCredential", () => {
  test("records the wanted credential when the sandbox reaches its hosts, and otherwise the one it does reach", () => {
    expect(sandboxCredential("claude", "subscription", ["api.anthropic.com", "github.com"])).toBe("subscription");
    expect(sandboxCredential("claude", "subscription", ["ai-gateway.vercel.sh", "github.com"]), "adopted gateway sandbox").toBe("gateway");
    expect(sandboxCredential("codex", "gateway", ["ai-gateway.vercel.sh"])).toBe("gateway");
  });

  test("an allow-all sandbox records the credential the turn wanted", () => {
    expect(sandboxCredential("claude", "subscription", "all")).toBe("subscription");
  });

  test("a sandbox that reaches no method records what the turn wanted", () => {
    expect(sandboxCredential("codex", "api_key", ["github.com"])).toBe("api_key");
    expect(sandboxCredential("codex", "subscription", ["api.openai.com", "chatgpt.com"])).toBe("api_key");
  });

  test("a sandbox with no recorded credential reads as gateway for Claude and unknown elsewhere", () => {
    expect(legacySandboxCredential("claude")).toBe("gateway");
    expect(legacySandboxCredential("codex")).toBeNull();
  });
});
