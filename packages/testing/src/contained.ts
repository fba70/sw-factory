import { describe } from "./test";

const PENDING = "needs a Linux sandbox: these suites move to Vercel Sandbox with its adapter";

/** A suite that needs Linux and root. It is skipped, never passed, until Vercel Sandbox runs it. */
export const describeContained = (label: string, _suite: () => void): void => describe.skip(`${label} (${PENDING})`);

export function runTestContainer(_args: string[]): string {
  throw new Error(PENDING);
}

export function removeTestContainer(_id: string): void {}

export const beforeContained = (_body: () => unknown, _timeoutMs?: number): void => {};
export const afterContained = (_body: () => unknown): void => {};
