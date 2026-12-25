import { CODEX_CONTEXT_TOKENS, gatewayModel, HARNESSES, type HarnessId } from "@factory/core";
import { LOGIN_FILES, type TurnAuth } from "../protocol";

export type AuthOf<K extends TurnAuth["kind"]> = Extract<TurnAuth, { kind: K }>;

type CredentialEnv = { readonly [K in TurnAuth["kind"]]?: (auth: AuthOf<K>) => Readonly<Record<string, string>> };

export type ProfileCredentials = { env: CredentialEnv; loginFile: string | null };

/** The model API is the one host of Claude Code's that its sandbox may reach. */
const CLAUDE_DIRECT = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1" } as const;

/** Both agents refuse to start without a key. The sandbox's firewall replaces this one on its way to the gateway. */
export const GATEWAY_KEY_PLACEHOLDER = "added-by-the-sandbox-firewall";

/** Keeps every call that bills per token below the long-prompt price, which Codex's usage report cannot show. */
const CODEX_PRICED_CONFIG = { model_context_window: CODEX_CONTEXT_TOKENS };

/** The set-up of AI Gateway's Codex page. The catalog gives Codex the gateway's names and limits of the models. */
const codexGatewayConfig = (baseUrl: string) => ({
  ...CODEX_PRICED_CONFIG,
  model_provider: "vercel",
  model: gatewayModel("codex", HARNESSES.codex.models[0]?.id ?? ""),
  model_providers: { vercel: { name: "Vercel AI Gateway", base_url: baseUrl, model_catalog_url: `${baseUrl}/models?catalog=full`, env_key: "AI_GATEWAY_API_KEY", wire_api: "responses" } },
});

export type ModelSetting = { via: "env"; name: string } | { via: "config_option" };

export type HarnessProfile = {
  harness: HarnessId;
  command: readonly string[];
  env: (credsDir: string) => Readonly<Record<string, string>>;
  credentials: ProfileCredentials;
  model: ModelSetting;
  modeAfterNew: string | null;
  user: string | null;
  cancelGraceMs: number;
  sessionMeta: SessionMeta | null;
};

export type SessionMeta = Readonly<Record<string, unknown>>;

const CANCEL_GRACE_MS = 30_000;

export const pstackPluginDir = (root: string) => `${root}/pstack/plugins/pstack`;
export const factoryPluginDir = (root: string) => `${root}/skills`;
export const PSTACK_SKILLS = [
  "poteto-mode",
  "how",
  "why",
  "tdd",
  "architect",
  "figure-it-out",
  "fix-ci",
  "fix-merge-conflicts",
  "unslop",
  "deslop",
  "no-comments",
  "technical-writing",
  "typescript-best-practices",
  "show-me-your-work",
  "principle-attack-the-premise",
  "principle-boundary-discipline",
  "principle-build-the-lever",
  "principle-encode-lessons-in-structure",
  "principle-exhaust-the-design-space",
  "principle-experience-first",
  "principle-explain-the-number",
  "principle-fix-root-causes",
  "principle-foundational-thinking",
  "principle-guard-the-context-window",
  "principle-laziness-protocol",
  "principle-make-operations-idempotent",
  "principle-migrate-callers-then-delete-legacy-apis",
  "principle-minimize-reader-load",
  "principle-model-the-domain",
  "principle-never-block-on-the-human",
  "principle-outcome-oriented-execution",
  "principle-prove-it-works",
  "principle-redesign-from-first-principles",
  "principle-separate-before-serializing-shared-state",
  "principle-sequence-verifiable-units",
  "principle-subtract-before-you-add",
  "principle-test-behavior-not-implementation",
  "principle-type-system-discipline",
] as const;

/**
 * Claude Code lists skills in about 8 100 characters and drops descriptions past that, so the filter keeps only the factory's own.
 * Filtering out the built-in workflow-authoring skill inlines it into the Workflow tool's description, and a turn has no use for Workflow.
 * A sandbox from a snapshot older than pstack has no pstack plugin, so it gets the factory skill alone, which the driver writes every turn.
 */
function claudeSessionMeta(root: string, exists: (path: string) => boolean): SessionMeta {
  const pstack = exists(pstackPluginDir(root));
  return {
    claudeCode: {
      options: {
        plugins: [{ type: "local", path: factoryPluginDir(root) }, ...(pstack ? [{ type: "local", path: pstackPluginDir(root) }] : [])],
        skills: ["factory:factory", ...(pstack ? PSTACK_SKILLS.map((name) => `pstack:${name}`) : [])],
        disallowedTools: ["Workflow"],
      },
    },
  };
}

/** What each harness's session/new and session/load carry, given the factory root and which of its paths this sandbox has. */
export const SESSION_META: { readonly [H in HarnessId]: (root: string, exists: (path: string) => boolean) => SessionMeta | null } = {
  claude: claudeSessionMeta,
  codex: () => null,
};

export const HARNESS_PROFILES: { readonly [H in HarnessId]: HarnessProfile & { harness: H } } = {
  claude: {
    harness: "claude",
    command: ["claude-agent-acp"],
    env: () => ({ IS_SANDBOX: "1" }),
    credentials: {
      env: {
        gateway: () => ({ ANTHROPIC_BASE_URL: HARNESSES.claude.gateway?.baseUrl ?? "", ANTHROPIC_AUTH_TOKEN: GATEWAY_KEY_PLACEHOLDER, ANTHROPIC_API_KEY: "", ...CLAUDE_DIRECT }),
        api_key: (auth) => ({ ANTHROPIC_API_KEY: auth.value, ...CLAUDE_DIRECT }),
        oauth_token: (auth) => ({ CLAUDE_CODE_OAUTH_TOKEN: auth.value, ...CLAUDE_DIRECT }),
      },
      loginFile: null,
    },
    model: { via: "env", name: "ANTHROPIC_MODEL" },
    modeAfterNew: "bypassPermissions",
    user: "runner",
    cancelGraceMs: CANCEL_GRACE_MS,
    sessionMeta: null,
  },
  codex: {
    harness: "codex",
    command: ["codex-acp"],
    env: (credsDir) => ({ CODEX_HOME: credsDir, NO_BROWSER: "1", INITIAL_AGENT_MODE: "agent-full-access" }),
    credentials: {
      env: {
        gateway: () => ({ AI_GATEWAY_API_KEY: GATEWAY_KEY_PLACEHOLDER, CODEX_CONFIG: JSON.stringify(codexGatewayConfig(HARNESSES.codex.gateway?.baseUrl ?? "")) }),
        api_key: (auth) => ({ CODEX_API_KEY: auth.value, DEFAULT_AUTH_REQUEST: JSON.stringify({ methodId: "api-key" }), CODEX_CONFIG: JSON.stringify(CODEX_PRICED_CONFIG) }),
      },
      loginFile: LOGIN_FILES.codex,
    },
    model: { via: "config_option" },
    modeAfterNew: null,
    user: "runner",
    cancelGraceMs: CANCEL_GRACE_MS,
    sessionMeta: null,
  },
};
