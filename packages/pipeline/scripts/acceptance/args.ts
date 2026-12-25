import type { Gate, Scenario } from "./model";

export const USAGE = `usage:
  pnpm exec tsx packages/pipeline/scripts/acceptance/cli.ts list
  pnpm exec tsx packages/pipeline/scripts/acceptance/cli.ts run <scenario|prefix*>... [--dry-run] [--local] [--stop-after N]
      [--deadline 5h] [--poll 30s] [--wait 24h] [--state <file>] [--i-understand-this-costs-money]
  pnpm exec tsx packages/pipeline/scripts/acceptance/cli.ts resume --state <file> [--dry-run] [--local] [--stop-after N]
      [--deadline 5h] [--poll 30s] [--wait 24h] [--i-understand-this-costs-money]`;

const DEFAULT_DEADLINE_MS = 5 * 3_600_000;
const DEFAULT_POLL_MS = 30_000;
const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000 } as const;

export interface Options {
  dryRun: boolean;
  local: boolean;
  stopAfter: number | null;
  deadlineMs: number;
  pollMs: number;
  waitMs: number | null;
  paid: boolean;
}

export type Args =
  | { kind: "list" }
  | ({ kind: "run"; scenarios: string[]; statePath: string | null } & Options)
  | ({ kind: "resume"; statePath: string } & Options)
  | { usage: string };

type Env = Record<string, string | undefined>;

export function parseDuration(text: string): number | null {
  const match = /^(\d+)([smh])$/.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  return amount > 0 ? amount * UNIT_MS[match[2] as keyof typeof UNIT_MS] : null;
}

const GATES: Record<Gate, (opts: Options, env: Env) => string | null> = {
  live: (opts) => (opts.dryRun || opts.local || opts.paid ? null : "a live run spends model and sandbox money: pass --i-understand-this-costs-money"),
  crash: (opts, env) => GATES.live(opts, env) ?? (opts.dryRun || env.ACCEPTANCE_CRASH === "1" ? null : "a crash scenario kills parts of the deployed factory: also set ACCEPTANCE_CRASH=1"),
};

export const gateRefusal = (name: string, scenario: Scenario, opts: Options, env: Env): string | null => {
  const refused = GATES[scenario.gate](opts, env);
  return refused ? `${name}: ${refused}` : null;
};

const selected = (arg: string, scenarios: Readonly<Record<string, Scenario>>): string[] =>
  arg.endsWith("*") ? Object.keys(scenarios).filter((name) => name.startsWith(arg.slice(0, -1))) : arg in scenarios ? [arg] : [];

const usage = (why: string) => ({ usage: `${why}\n${USAGE}` });

export function parseArgs(argv: readonly string[], env: Env, scenarios: Readonly<Record<string, Scenario>>): Args {
  const [command, ...rest] = argv;
  if (command === "list" && rest.length === 0) return { kind: "list" };
  if (command !== "run" && command !== "resume") return usage(command ? `unknown command ${command}` : "name a command");

  const opts: Options = { dryRun: false, local: false, stopAfter: null, deadlineMs: DEFAULT_DEADLINE_MS, pollMs: DEFAULT_POLL_MS, waitMs: null, paid: false };
  const names: string[] = [];
  let statePath: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string;
    const value = () => rest[++i] ?? "";
    switch (arg) {
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--local":
        opts.local = true;
        break;
      case "--i-understand-this-costs-money":
        opts.paid = true;
        break;
      case "--stop-after": {
        const raw = value();
        const n = /^\d+$/.test(raw) ? Number(raw) : 0;
        if (n < 1) return usage(`--stop-after takes a step number, not "${raw}"`);
        opts.stopAfter = n;
        break;
      }
      case "--state": {
        const raw = value();
        if (raw === "" || raw.startsWith("--")) return usage(`--state takes a file path, not "${raw}"`);
        statePath = raw;
        break;
      }
      case "--deadline":
      case "--poll":
      case "--wait": {
        const raw = value();
        const ms = parseDuration(raw);
        if (ms === null) return usage(`${arg} takes a duration like 30s, 20m or 5h, not "${raw}"`);
        if (arg === "--deadline") opts.deadlineMs = ms;
        else if (arg === "--poll") opts.pollMs = ms;
        else opts.waitMs = ms;
        break;
      }
      default:
        if (arg.startsWith("--")) return usage(`unknown option ${arg}`);
        if (command === "resume") return usage(`resume reads its scenario from --state, not "${arg}"`);
        const matched = selected(arg, scenarios);
        if (matched.length === 0) return usage(arg.endsWith("*") ? `no scenario starts with ${arg.slice(0, -1)}` : `unknown scenario ${arg}; known: ${Object.keys(scenarios).join(", ")}`);
        for (const name of matched) if (!names.includes(name)) names.push(name);
    }
  }

  if (command === "resume") return statePath === null ? usage("resume needs --state <file>") : { kind: "resume", statePath, ...opts };

  if (names.length === 0) return usage("name at least one scenario");
  if (statePath !== null && names.length > 1) {
    const parking = names.filter((n) => (scenarios[n] as Scenario).steps.some((s) => s.do === "park"));
    if (parking.length > 0) return usage(`${parking.join(", ")} parks across runs, so with --state it runs alone`);
  }
  for (const name of names) {
    const refused = gateRefusal(name, scenarios[name] as Scenario, opts, env);
    if (refused) return usage(refused);
  }
  return { kind: "run", scenarios: names, statePath, ...opts };
}
