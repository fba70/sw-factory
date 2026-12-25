import { ChangeSetRefused } from "@factory/driver/host";
import { GitHubError } from "@factory/github";
import { hasEnded, statusOf } from "@factory/sandbox";

export type Failure = { kind: "transient" | "repeatable" | "gone"; detail: string };

export class Refused extends Error {
  override readonly name = "Refused";
}

const DETAIL_MAX = 2_000;
const GITHUB_REPEATABLE = [400, 401, 404];

export function classify(error: unknown): Failure {
  const detail = (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, DETAIL_MAX);
  if (error instanceof Refused || error instanceof ChangeSetRefused) return { kind: "repeatable", detail };
  if (error instanceof GitHubError) {
    // GitHub answers a rate limit with 403, and a ref it has not caught up on after a push with 409 or 422.
    return { kind: GITHUB_REPEATABLE.includes(error.status) ? "repeatable" : "transient", detail };
  }
  if (hasEnded(error)) return { kind: "gone", detail };
  // A stop cut the call off; the files are still there, and the next call resumes the sandbox.
  if (typeof error === "object" && error !== null && "sandboxStatus" in error && error.sandboxStatus !== undefined) return { kind: "transient", detail };
  const status = statusOf(error);
  if (status === undefined) return { kind: "transient", detail };
  return { kind: status === 408 || status === 429 || status >= 500 ? "transient" : "repeatable", detail };
}
