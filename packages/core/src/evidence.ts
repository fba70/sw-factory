import { z } from "zod";
import { RepoFullName } from "./ids";
import { CHECKS, logExcerpt, type Recipe, redactSecrets } from "./recipe";
import { scriptsOf } from "./trusted-checks";

export const EVIDENCE_CHECKS = [...CHECKS, "custom"] as const;
export type EvidenceCheckName = (typeof EVIDENCE_CHECKS)[number];
export const PRODUCERS = ["agent", "runner"] as const;
export type Producer = (typeof PRODUCERS)[number];
export const CHECK_SOURCES = ["recipe", "package", "none"] as const;
export type CheckSource = (typeof CHECK_SOURCES)[number];

export const OUTPUT_TAIL_LINES = 40;
export const OUTPUT_TAIL_CHARS = 4000;
/** The most output a check keeps in memory before the tail is cut. */
export const OUTPUT_KEEP_CHARS = 64_000;
export const MAX_EVIDENCE_CHECKS = 20;
export const CHECK_TIMEOUT_MS = 20 * 60_000;

export const SHA = /^[0-9a-f]{40}$/;
export const shortSha = (sha: string) => sha.slice(0, 7);

export const evidenceCheckSchema = z.object({
  name: z.enum(EVIDENCE_CHECKS),
  command: z.string().max(2000),
  /** Null when the command was killed, timed out or never started. */
  exitCode: z.number().int().nullable(),
  startedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  /** The end of the combined output, redacted and capped at OUTPUT_TAIL_CHARS. */
  outputTail: z.string().max(OUTPUT_TAIL_CHARS),
  passed: z.boolean(),
});
export type EvidenceCheck = z.infer<typeof evidenceCheckSchema>;

/** What an evidence event carries besides the event's own id, session and time. */
export const evidenceShape = {
  jobKey: z.string().min(1),
  attempt: z.number().int().positive(),
  repo: RepoFullName,
  sha: z.string().regex(SHA),
  /** False when the tree had uncommitted changes or HEAD moved while the checks ran: then it proves nothing about sha. */
  clean: z.boolean(),
  producer: z.enum(PRODUCERS),
  source: z.enum(CHECK_SOURCES),
  checks: z.array(evidenceCheckSchema).max(MAX_EVIDENCE_CHECKS),
};
export const evidencePayloadSchema = z.object(evidenceShape);

export const CHECKS_ERROR_MAX = 2_000;
/** Why the runner recorded no check results at all: the commit could not be fetched, or its run ended without one. */
export const checksError = z.string().max(CHECKS_ERROR_MAX).nullable();
export type EvidencePayload = z.infer<typeof evidencePayloadSchema>;

const checkSummarySchema = evidenceCheckSchema.pick({ name: true, passed: true, exitCode: true, durationMs: true });

/** The job's latest evidence for its current attempt, kept on the job row for cards and the inbox. */
export const evidenceSummarySchema = z.object({
  sha: z.string(),
  attempt: z.number().int(),
  clean: z.boolean(),
  producer: z.enum(PRODUCERS),
  source: z.enum(CHECK_SOURCES),
  at: z.string(),
  checks: z.array(checkSummarySchema),
  error: checksError.optional(),
});
export type EvidenceSummary = z.infer<typeof evidenceSummarySchema>;

export const summarize = (e: Pick<EvidencePayload, "sha" | "attempt" | "clean" | "producer" | "source" | "checks"> & { error?: string | null }, at: Date): EvidenceSummary => ({
  ...(e.error ? { error: e.error } : {}),
  sha: e.sha,
  attempt: e.attempt,
  clean: e.clean,
  producer: e.producer,
  source: e.source,
  at: at.toISOString(),
  checks: e.checks.map(({ name, passed, exitCode, durationMs }) => ({ name, passed, exitCode, durationMs })),
});

export const parseSummary = (value: unknown): EvidenceSummary | null => evidenceSummarySchema.safeParse(value).data ?? null;

export type PlannedCheck = { name: EvidenceCheckName; command: string };
export type CheckPlan = {
  source: CheckSource;
  /** What a fresh checkout runs before the checks; the agent's own worktree has it done already. */
  setup: string[];
  checks: PlannedCheck[];
  /** Env var names whose values the output tails must not show. */
  envNames: string[];
};

const PACKAGE_MANAGERS = [
  { lock: ["bun.lock", "bun.lockb"], run: "bun run", install: "bun install --frozen-lockfile" },
  { lock: ["pnpm-lock.yaml"], run: "pnpm run", install: "pnpm install --frozen-lockfile" },
  { lock: ["yarn.lock"], run: "yarn run", install: "yarn install --frozen-lockfile" },
  { lock: ["package-lock.json"], run: "npm run", install: "npm ci" },
] as const;
const NO_LOCKFILE = { run: "npm run", install: "npm install" } as const;

/**
 * The checks a repo defines: its recipe's checks when it has a recipe, else the package.json
 * scripts named like the recipe's checks, run with the package manager its lockfile names.
 */
export function planChecks({ recipe, packageJson, files }: { recipe: Recipe | null; packageJson: string | null; files: readonly string[] }): CheckPlan {
  if (recipe) {
    return {
      source: "recipe",
      setup: recipe.setup,
      checks: CHECKS.flatMap((name) => {
        const command = recipe.checks[name];
        return command ? [{ name, command }] : [];
      }),
      envNames: (recipe.env ?? []).map((e) => e.name),
    };
  }
  const scripts = scriptsOf(packageJson) ?? {};
  const names = CHECKS.filter((name) => name in scripts);
  if (names.length === 0) return { source: "none", setup: [], checks: [], envNames: [] };
  const pm = PACKAGE_MANAGERS.find((m) => m.lock.some((lock) => files.includes(lock))) ?? NO_LOCKFILE;
  return { source: "package", setup: [pm.install], checks: names.map((name) => ({ name, command: `${pm.run} ${name}` })), envNames: [] };
}

/** Names whose values never belong in an output tail, whatever the recipe lists. */
export const SECRET_ENV = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CODEX_API_KEY", "OPENAI_API_KEY", "CURSOR_API_KEY", "XAI_API_KEY", "GITHUB_TOKEN", "GH_TOKEN", "FACTORY_INGEST_SECRET", "DATABASE_URL", "DATABASE_URL_UNPOOLED"];

/**
 * The end of a check's output worth keeping: credentials redacted by name and by shape
 * (./recipe `logExcerpt`), any known secret value replaced wherever it appears, cut to
 * OUTPUT_TAIL_LINES lines and OUTPUT_TAIL_CHARS characters.
 */
export function outputTail(output: string, { envNames = [], secrets = [] }: { envNames?: readonly string[]; secrets?: readonly string[] } = {}) {
  return logExcerpt(redactSecrets(output.slice(-OUTPUT_KEEP_CHARS), secrets), [...envNames, ...SECRET_ENV], OUTPUT_TAIL_LINES).slice(-OUTPUT_TAIL_CHARS);
}

/**
 * Runs one command; exitCode null when it was killed or never started. Output is stdout and stderr
 * together. It throws only when the machine itself is unreachable, which is no result for the check.
 */
export type CheckRunner = (command: string, timeoutMs: number) => Promise<{ exitCode: number | null; output: string }>;

/** A command as bash runs it, with stderr into stdout so the tail reads in order. */
export const combined = (command: string) => `exec 2>&1\n${command}`;

/**
 * Runs the planned checks one after another, every one even after a failure, so the evidence says
 * which pass and which fail. A setup that fails is recorded as a failed custom check before them.
 */
export async function runChecks(
  plan: Pick<CheckPlan, "checks" | "envNames"> & { setup?: readonly string[] },
  run: CheckRunner,
  { secrets = [], timeoutMs = CHECK_TIMEOUT_MS, now = Date.now }: { secrets?: readonly string[]; timeoutMs?: number; now?: () => number } = {},
): Promise<EvidenceCheck[]> {
  const steps: PlannedCheck[] = [...(plan.setup?.length ? [{ name: "custom" as const, command: plan.setup.join(" && ") }] : []), ...plan.checks];
  const results: EvidenceCheck[] = [];
  for (const step of steps.slice(0, MAX_EVIDENCE_CHECKS)) {
    const started = now();
    const { exitCode, output } = await run(step.command, timeoutMs);
    results.push({
      name: step.name,
      command: step.command.slice(0, 2000),
      exitCode,
      startedAt: new Date(started).toISOString(),
      durationMs: Math.max(0, Math.round(now() - started)),
      outputTail: outputTail(output, { envNames: plan.envNames, secrets }),
      passed: exitCode === 0,
    });
  }
  return results;
}

export type EvidenceLine = { text: string; tone: "success" | "destructive" | "warning" | "muted" };

/**
 * The line a card shows apart from its stage: the latest evidence, held against the PR head when
 * the runner knows it. Null when nothing was verified and nothing is waiting on it.
 */
export function evidenceLine(summary: EvidenceSummary | null, headSha: string | null, { expected }: { expected: boolean }): EvidenceLine | null {
  if (!summary) return expected ? { text: "Not verified at head", tone: "warning" } : null;
  if (headSha && summary.sha !== headSha) return { text: "Not verified at head", tone: "warning" };
  const passed = summary.checks.filter((c) => c.passed).length;
  const count = `${passed}/${summary.checks.length} check${summary.checks.length === 1 ? "" : "s"}`;
  const at = shortSha(summary.sha);
  if (summary.error) return { text: `Checks did not run at ${at}`, tone: "warning" };
  if (summary.checks.length === 0) return { text: `No checks defined · ${at}`, tone: "warning" };
  if (!summary.clean) return { text: `Not verified at ${at} · uncommitted changes`, tone: "warning" };
  if (passed < summary.checks.length) return { text: `Checks failed at ${at} · ${count}`, tone: "destructive" };
  return { text: `Verified at ${at} · ${count}`, tone: "success" };
}

export const CHECK_NAME_LABELS: Record<EvidenceCheckName, string> = { test: "Tests", lint: "Lint", typecheck: "Typecheck", build: "Build", custom: "Setup" };

export const PRODUCER_LABELS: Record<Producer, string> = { agent: "the agent", runner: "the factory" };

export function formatDuration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * Whether a checks result is for a head the PR has moved past: another head's checks started after its own. A run records
 * its own start before any work, so every result follows its start in the log.
 */
export function supersededHead(started: readonly string[], sha: string): boolean {
  const last = started.lastIndexOf(sha);
  return last >= 0 && started.slice(last + 1).some((other) => other !== sha);
}
