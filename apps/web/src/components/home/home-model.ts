import { nextSetupStep, type SetupStep } from "@factory/core";

export type StarterIcon = "bug" | "test" | "feature" | "upgrade";

/** Starting points for the composer. Each fills the task box; the reader replaces the bracketed part. */
export const STARTERS: readonly { label: string; icon: StarterIcon; text: string }[] = [
  { label: "Fix a bug", icon: "bug", text: "Fix [what is broken]. Find the cause first, keep the change small, and add a test that fails without the fix." },
  { label: "Add tests", icon: "test", text: "Add tests for [module or behaviour], covering the edge cases. Do not change the code under test." },
  { label: "Build a feature", icon: "feature", text: "Add [the feature]. It should [what the user sees]. Follow the existing patterns of this repo." },
  { label: "Upgrade a dependency", icon: "upgrade", text: "Upgrade [package] to its latest version, fix what breaks, and note any behaviour change in the PR." },
];

/** The first bracketed placeholder in a starter, so the composer can select it for the reader to type over. */
export function placeholderRange(text: string): [number, number] | null {
  const start = text.indexOf("[");
  const end = text.indexOf("]", start);
  return start === -1 || end === -1 ? null : [start, end + 1];
}

export type DayPart = "night" | "morning" | "afternoon" | "evening";

export function dayPartAt(hour: number): DayPart {
  if (hour < 5) return "night";
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  return "evening";
}

/** The setup step Home's line points at: the one /setup marks next, except filing the first job, which the composer itself is for. */
export const homeSetupStep = (steps: readonly SetupStep[]): SetupStep | null => {
  const next = nextSetupStep(steps);
  return next?.href && next.id !== "first_job" ? next : null;
};
