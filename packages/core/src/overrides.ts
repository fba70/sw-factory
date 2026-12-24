import { type HarnessChoice, HARNESS_IDS, HARNESSES, type HarnessId } from "./harness";
import type { RepoFullName } from "./ids";

const OVERRIDE_KEYS = ["agent", "model", "repo"] as const;
type OverrideKey = (typeof OVERRIDE_KEYS)[number];

export type Overrides = { kind: "ok"; harness: HarnessChoice | null; repo: string | null } | { kind: "refused"; note: string };

const isOverrideKey = (key: string): key is OverrideKey => OVERRIDE_KEYS.some((k) => k === key);
const isHarnessId = (value: string): value is HarnessId => HARNESS_IDS.some((id) => id === value);
const harnessesOffering = (model: string) => HARNESS_IDS.filter((id) => HARNESSES[id].models.some((m) => m.id === model));

/** Reads `agent:<harness>`, `model:<model>` and `repo:<owner/name or name>` from a ticket's labels, keys and values compared case-insensitively. Other labels are ignored. */
export function parseOverrides(labels: readonly string[]): Overrides {
  const named = new Map<OverrideKey, Map<string, string>>();
  for (const label of labels) {
    const colon = label.indexOf(":");
    const key = label.slice(0, colon).trim().toLowerCase();
    if (colon < 0 || !isOverrideKey(key)) continue;
    const value = label.slice(colon + 1).trim();
    if (value === "") return { kind: "refused", note: `The label ${label.trim()} names no ${key}.` };
    const values = named.get(key) ?? new Map<string, string>();
    values.set(value.toLowerCase(), value);
    named.set(key, values);
  }
  for (const [key, values] of named) {
    if (values.size > 1) return { kind: "refused", note: `Conflicting labels: ${[...values.values()].map((v) => `${key}:${v}`).join(", ")}. Keep one.` };
  }
  const only = (key: OverrideKey) => [...(named.get(key)?.keys() ?? [])][0] ?? null;
  const agent = only("agent");
  const model = only("model");
  const repo = [...(named.get("repo")?.values() ?? [])][0] ?? null;

  if (agent !== null && !isHarnessId(agent)) return { kind: "refused", note: `agent:${agent} is not a harness. Use one of ${HARNESS_IDS.join(", ")}.` };
  if (model === null) return { kind: "ok", harness: agent === null ? null : { harness: agent }, repo };
  const offering = harnessesOffering(model);
  if (offering.length === 0) return { kind: "refused", note: `model:${model} is not a model any harness offers.` };
  if (agent !== null && !offering.includes(agent)) return { kind: "refused", note: `${HARNESSES[agent].label} does not offer model:${model}.` };
  if (agent === null && offering.length > 1) return { kind: "refused", note: `model:${model} is offered by more than one harness. Add an agent: label.` };
  return { kind: "ok", harness: { harness: agent ?? offering[0]!, model }, repo };
}

/** The registered repo a label names: its full name, or a name only one registered repo has. Case-insensitive. */
export function routeRepo(name: string, registered: readonly RepoFullName[]): RepoFullName | null {
  const wanted = name.trim().toLowerCase();
  const exact = registered.find((repo) => repo.toLowerCase() === wanted);
  if (exact || wanted.includes("/")) return exact ?? null;
  const short = registered.filter((repo) => repo.slice(repo.indexOf("/") + 1).toLowerCase() === wanted);
  return short.length === 1 ? short[0]! : null;
}
