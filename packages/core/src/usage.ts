import { z } from "zod";
import { runLifetimeMs } from "./dispatch";

export interface TurnTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type TurnMetering = { kind: "cost"; usd: number; tokens: TurnTokens | null } | { kind: "tokens"; tokens: TurnTokens } | { kind: "not_metered" };

export const totalTokens = (tokens: TurnTokens): number => tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

export const reportedTokens = (tokens: TurnTokens): TurnTokens | null => (totalTokens(tokens) === 0 ? null : tokens);

export function meteringOf({ costUsd, tokens, unmetered }: { costUsd: number | null; tokens: TurnTokens | null; unmetered: boolean }): TurnMetering {
  if (costUsd !== null && !unmetered) return { kind: "cost", usd: costUsd, tokens };
  if (tokens !== null) return { kind: "tokens", tokens };
  return { kind: "not_metered" };
}

export interface ModelSpend {
  usd: number | null;
  tokens: TurnTokens | null;
  unpricedTokens: TurnTokens | null;
  unmeteredTurns: number;
}

export const NO_MODEL_SPEND: ModelSpend = { usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 0 };

const addTokens = (a: TurnTokens | null, b: TurnTokens | null): TurnTokens | null =>
  a === null ? b : b === null ? a : { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };

const roundUsd = (usd: number) => Math.round(usd * 1e6) / 1e6;

export function modelSpendOf(turns: readonly { metering: TurnMetering; ran: boolean }[]): ModelSpend {
  return turns.reduce<ModelSpend>((spend, { metering, ran }) => {
    switch (metering.kind) {
      case "cost":
        return { ...spend, usd: roundUsd((spend.usd ?? 0) + metering.usd), tokens: addTokens(spend.tokens, metering.tokens) };
      case "tokens":
        return { ...spend, tokens: addTokens(spend.tokens, metering.tokens), unpricedTokens: addTokens(spend.unpricedTokens, metering.tokens) };
      case "not_metered":
        return ran ? { ...spend, unmeteredTurns: spend.unmeteredTurns + 1 } : spend;
    }
  }, NO_MODEL_SPEND);
}

export function addModelSpend(a: ModelSpend, b: ModelSpend): ModelSpend {
  return { usd: a.usd === null ? b.usd : b.usd === null ? a.usd : roundUsd(a.usd + b.usd), tokens: addTokens(a.tokens, b.tokens), unpricedTokens: addTokens(a.unpricedTokens, b.unpricedTokens), unmeteredTurns: a.unmeteredTurns + b.unmeteredTurns };
}

/** Vercel Sandbox's list prices, the size every sandbox has, and about how long a job sandbox still runs after its work ended, until the pipeline stops it. */
export const SANDBOX_BILLING = { cpuUsdPerActiveHour: 0.128, memoryUsdPerGbHour: 0.0212, vcpus: 2, memoryGb: 4, idleTailMs: 2 * 60_000 } as const;
/** The most an awake hour costs, with every CPU busy. An agent mostly waits for its model, so a real hour costs less. */
export const SANDBOX_USD_PER_HOUR = SANDBOX_BILLING.vcpus * SANDBOX_BILLING.cpuUsdPerActiveHour + SANDBOX_BILLING.memoryGb * SANDBOX_BILLING.memoryUsdPerGbHour;

const CLOCK_SPAN_MAX_MS = Math.max(runLifetimeMs("runTurn"), runLifetimeMs("runCommand"), runLifetimeMs("runChecks"));

export const earliestClockFactFor = (periodStart: Date): Date => new Date(periodStart.getTime() - SANDBOX_BILLING.idleTailMs - CLOCK_SPAN_MAX_MS);

export type ClockKey = `turn:${string}` | `command:${string}` | `checks:${string}` | `attached:${number}`;

export interface ClockSpan {
  from: number;
  to: number | null;
  sandbox: "job" | "checks";
}

export interface SandboxClock {
  spans: Readonly<Record<ClockKey, ClockSpan>>;
  releasedAt: number | null;
}

export const NO_SANDBOX_CLOCK: SandboxClock = { spans: {}, releasedAt: null };

export type ClockFact = { kind: "began"; key: ClockKey; at: number; sandbox: ClockSpan["sandbox"] } | { kind: "ended"; key: ClockKey; at: number } | { kind: "released"; at: number };

export function clockWith(clock: SandboxClock, fact: ClockFact): SandboxClock {
  switch (fact.kind) {
    case "began":
      return clock.spans[fact.key] ? clock : { ...clock, spans: { ...clock.spans, [fact.key]: { from: fact.at, to: null, sandbox: fact.sandbox } } };
    case "ended": {
      const span = clock.spans[fact.key];
      return span ? { ...clock, spans: { ...clock.spans, [fact.key]: { ...span, to: fact.at } } } : clock;
    }
    case "released":
      return { ...clock, releasedAt: clock.releasedAt ?? fact.at };
  }
}

export interface AwakeWindow {
  from: number;
  to: number | null;
}

export function awakeWindows(clock: SandboxClock): AwakeWindow[] {
  const released = (to: number | null) => (clock.releasedAt === null ? to : Math.min(to ?? clock.releasedAt, clock.releasedAt));
  const job: AwakeWindow[] = [];
  const checks: AwakeWindow[] = [];
  for (const span of Object.values(clock.spans)) {
    const to = released(span.to === null ? null : span.to + (span.sandbox === "job" ? SANDBOX_BILLING.idleTailMs : 0));
    if (to !== null && to <= span.from) continue;
    (span.sandbox === "job" ? job : checks).push({ from: span.from, to });
  }
  job.sort((a, b) => a.from - b.from);
  const merged: AwakeWindow[] = [];
  for (const window of job) {
    const open = merged.at(-1);
    if (open && (open.to === null || window.from <= open.to)) open.to = open.to === null || window.to === null ? null : Math.max(open.to, window.to);
    else merged.push({ ...window });
  }
  return [...merged, ...checks];
}

export const awakeSeconds = (windows: readonly AwakeWindow[], now: number, since = Number.NEGATIVE_INFINITY): number =>
  Math.round(windows.reduce((ms, w) => ms + Math.max(0, Math.min(w.to ?? now, now) - Math.max(w.from, since)), 0) / 1000);

export const computeSeconds = (clock: SandboxClock, now: number): number => awakeSeconds(awakeWindows(clock), now);

export const jobAwake = (attempts: readonly SandboxClock[]): AwakeWindow[] => attempts.flatMap(awakeWindows);

export const SettledWindow = z.object({ from: z.number(), to: z.number() });
export type SettledWindow = z.infer<typeof SettledWindow>;

export const settledAwake = (windows: readonly AwakeWindow[]): readonly SettledWindow[] | null => (windows.every((w): w is SettledWindow => w.to !== null) ? windows : null);

export const computeUsd = (seconds: number, usdPerHour: number): number => (seconds / 3600) * usdPerHour;

export interface JobSpend {
  model: ModelSpend;
  awake: AwakeWindow[];
}

export const NO_JOB_SPEND: JobSpend = { model: NO_MODEL_SPEND, awake: [] };
