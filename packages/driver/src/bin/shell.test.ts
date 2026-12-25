import { HARNESS_IDS, TurnId } from "@factory/core";
import { describe, expect, test } from "@factory/testing/test";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { AUTH_KINDS, DRIVER_PROTOCOL, type TurnInput } from "../protocol";
import { GATEWAY_KEY_PLACEHOLDER, HARNESS_PROFILES } from "./harness";
import { agentEnv, writeCredentials } from "./shell";

const turn = TurnId.parse("turn_shell");
const base = { protocol: DRIVER_PROTOCOL, turn_id: turn, input_id: turn, prompt: "p", resume: null, cwd: "/workspace/demo", model: "gpt-5.5" } as const;
const KEY = "sk-proj-not-a-real-key-0000";
const LOGIN = JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "a".repeat(40), refresh_token: "r".repeat(40) } });

describe("agentEnv", () => {
  test("a codex api_key turn sets CODEX_API_KEY and no ANTHROPIC_ variable", () => {
    const input: TurnInput = { ...base, harness: "codex", auth: { kind: "api_key", value: KEY } };
    const env = agentEnv(HARNESS_PROFILES.codex, input, null, "/factory/creds/codex");
    expect(env).toMatchObject({ CODEX_API_KEY: KEY, DEFAULT_AUTH_REQUEST: '{"methodId":"api-key"}', CODEX_HOME: "/factory/creds/codex", NO_BROWSER: "1", INITIAL_AGENT_MODE: "agent-full-access" });
    expect(Object.keys(env).filter((name) => name.startsWith("ANTHROPIC_"))).toEqual([]);
  });

  test("a file turn puts no key in env, nor a key's sign-in method", () => {
    const file: TurnInput = { ...base, harness: "codex", auth: { kind: "file", text: LOGIN } };
    expect(Object.values(agentEnv(HARNESS_PROFILES.codex, file, null, "/c"))).not.toContain(KEY);
    expect(agentEnv(HARNESS_PROFILES.codex, file, null, "/c").CODEX_API_KEY).toBeUndefined();
    expect(agentEnv(HARNESS_PROFILES.codex, file, null, "/c").DEFAULT_AUTH_REQUEST).toBeUndefined();
  });

  test("every harness gets the base image's headless browser and no version check that egress would block", () => {
    for (const harness of HARNESS_IDS) {
      const env = agentEnv(HARNESS_PROFILES[harness], { ...base, harness, auth: { kind: "api_key", value: KEY } }, null, "/c");
      expect(env, harness).toMatchObject({ AGENT_BROWSER_EXECUTABLE_PATH: "/usr/local/bin/chrome-headless-shell", AGENT_BROWSER_NO_VERSION_CHECK: "1" });
    }
  });

  test("a Claude gateway turn gets the gateway's address, a placeholder for the key, an empty ANTHROPIC_API_KEY and its bare model name", () => {
    const env = agentEnv(HARNESS_PROFILES.claude, { ...base, model: "claude-haiku-5-5", harness: "claude", auth: { kind: "gateway" } }, null, "/c");
    expect(env).toMatchObject({ IS_SANDBOX: "1", ANTHROPIC_BASE_URL: "https://ai-gateway.vercel.sh/claude-code", ANTHROPIC_AUTH_TOKEN: GATEWAY_KEY_PLACEHOLDER, ANTHROPIC_API_KEY: "", ANTHROPIC_MODEL: "claude-haiku-5-5" });
  });

  test("a Codex gateway turn gets the gateway as its model provider, with a placeholder for the key and no OpenAI key", () => {
    const env = agentEnv(HARNESS_PROFILES.codex, { ...base, harness: "codex", auth: { kind: "gateway" } }, null, "/c");
    expect(env.AI_GATEWAY_API_KEY).toBe(GATEWAY_KEY_PLACEHOLDER);
    expect(env.CODEX_API_KEY).toBeUndefined();
    const base_url = "https://ai-gateway.vercel.sh/codex/v1";
    expect(JSON.parse(env.CODEX_CONFIG ?? "null")).toEqual({
      model_provider: "vercel",
      model: "openai/gpt-6.2-sol",
      model_context_window: 272_000,
      model_providers: { vercel: { name: "Vercel AI Gateway", base_url, model_catalog_url: `${base_url}/models?catalog=full`, env_key: "AI_GATEWAY_API_KEY", wire_api: "responses" } },
    });
  });

  test("Codex on a key keeps every call below the long-prompt price, and on a subscription uses the model's own window", () => {
    const configOf = (auth: TurnInput["auth"]) => agentEnv(HARNESS_PROFILES.codex, { ...base, harness: "codex", auth }, null, "/c").CODEX_CONFIG;
    expect(JSON.parse(configOf({ kind: "api_key", value: KEY }) ?? "null")).toEqual({ model_context_window: 272_000 });
    expect(configOf({ kind: "file", text: LOGIN })).toBeUndefined();
  });

  test("a gateway turn hands no value the gateway would take as a key", () => {
    for (const harness of HARNESS_IDS) expect(JSON.stringify(agentEnv(HARNESS_PROFILES[harness], { ...base, harness, auth: { kind: "gateway" } }, null, "/c")), harness).not.toMatch(/vck_|sk-/);
  });
});

describe("agentEnv for Claude on its own credential", () => {
  const TOKEN = `sk-ant-oat01-${"Tk_9-".repeat(16)}`;
  const ANTHROPIC_KEY = "sk-ant-api03-not-a-real-key-0000";
  const DIRECT = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1" };

  test("a setup token sets CLAUDE_CODE_OAUTH_TOKEN and nothing the CLI would prefer over it", () => {
    const env = agentEnv(HARNESS_PROFILES.claude, { ...base, model: null, harness: "claude", auth: { kind: "oauth_token", value: TOKEN } }, null, "/c");
    expect(env).toMatchObject({ IS_SANDBOX: "1", CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ...DIRECT });
    for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]) expect(env[name], name).toBeUndefined();
  });

  test("an Anthropic key sets ANTHROPIC_API_KEY and never the gateway's base URL or token", () => {
    const env = agentEnv(HARNESS_PROFILES.claude, { ...base, model: null, harness: "claude", auth: { kind: "api_key", value: ANTHROPIC_KEY } }, null, "/c");
    expect(env).toMatchObject({ ANTHROPIC_API_KEY: ANTHROPIC_KEY, ...DIRECT });
    for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) expect(env[name], name).toBeUndefined();
  });

  test("a Claude token turn creates no creds dir either", () => {
    const root = mkdtempSync(`${tmpdir()}/creds-`);
    writeCredentials(`${root}/claude`, HARNESS_PROFILES.claude, { ...base, harness: "claude", auth: { kind: "oauth_token", value: TOKEN } }, null);
    expect(() => statSync(`${root}/claude`)).toThrow();
  });
});

describe("the credential table", () => {
  test("every credential kind a harness accepts sets its env or lands as a login file, and no kind is handled that it refuses", () => {
    for (const harness of HARNESS_IDS) {
      const { env, loginFile } = HARNESS_PROFILES[harness].credentials;
      const handled = [...Object.keys(env), ...(loginFile === null ? [] : ["file"])].sort();
      expect(handled, harness).toEqual([...AUTH_KINDS[harness]].sort());
    }
  });
});

describe("writeCredentials", () => {
  const mode = (path: string) => statSync(path).mode & 0o777;

  test("a file credential is written 0600 in a 0700 dir at the profile's path, and rewriting it is idempotent", () => {
    const root = mkdtempSync(`${tmpdir()}/creds-`);
    for (const [harness, path] of [["codex", "codex/auth.json"]] as const) {
      const input: TurnInput = { ...base, harness, auth: { kind: "file", text: LOGIN } };
      writeCredentials(`${root}/${harness}`, HARNESS_PROFILES[harness], input, null);
      writeCredentials(`${root}/${harness}`, HARNESS_PROFILES[harness], input, null);
      expect(readFileSync(`${root}/${path}`, "utf8")).toBe(LOGIN);
      expect(mode(`${root}/${path}`)).toBe(0o600);
      expect(mode(`${root}/${harness}`)).toBe(0o700);
    }
  });

  test("an api_key turn gets its empty 0700 creds dir, which codex-acp needs as CODEX_HOME, and no file", () => {
    const root = mkdtempSync(`${tmpdir()}/creds-`);
    writeCredentials(`${root}/codex`, HARNESS_PROFILES.codex, { ...base, harness: "codex", auth: { kind: "api_key", value: KEY } }, null);
    expect(mode(`${root}/codex`)).toBe(0o700);
    expect(readdirSync(`${root}/codex`)).toEqual([]);
  });

  test("a claude turn creates no creds dir", () => {
    const root = mkdtempSync(`${tmpdir()}/creds-`);
    writeCredentials(`${root}/claude`, HARNESS_PROFILES.claude, { ...base, harness: "claude", auth: { kind: "gateway" } }, null);
    expect(() => statSync(`${root}/claude`)).toThrow();
  });
});
