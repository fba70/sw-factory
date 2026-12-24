import { JobId, parsePngStructure, type Principal, type RepoFullName, SCREENSHOT_LIMITS } from "@factory/core";
import type { RecordedScreenshot } from "@factory/db";
import { GitSha } from "@factory/github";
import { createHash } from "node:crypto";
import { SCREENSHOT_POLICY } from "../security";

export interface ScreenshotRouteDeps {
  principal(headers: Headers): Promise<Principal | null>;
  recorded(job: JobId, blob: string): Promise<RecordedScreenshot | null>;
  blob(repo: RepoFullName, sha: string, maxBytes: number): Promise<Uint8Array | null>;
  log(msg: string, fields: Record<string, unknown>): void;
}

const refuse = (status: number, text: string) => new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

const etagOf = (blob: string) => `"${blob}"`;

const matches = (ifNoneMatch: string | null, etag: string) =>
  ifNoneMatch !== null && ifNoneMatch.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag || tag.trim() === "*");

export async function screenshotResponse(request: Request, params: { id: string; blob: string }, deps: ScreenshotRouteDeps): Promise<Response> {
  if (!(await deps.principal(request.headers))) return refuse(401, "Sign in to see this screenshot.");
  const job = JobId.safeParse(decodeURIComponent(params.id));
  const blob = GitSha.safeParse(params.blob);
  if (!job.success || !blob.success) return refuse(400, "Expected /api/jobs/<job>/screenshots/<40-hex blob sha>.");
  const recorded = await deps.recorded(job.data, blob.data);
  if (!recorded) return refuse(404, "This job recorded no such screenshot.");
  const etag = etagOf(blob.data);
  const cached = { ETag: etag, "Cache-Control": "private, max-age=31536000, immutable" };
  if (matches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers: cached });

  let bytes: Uint8Array | null;
  try {
    bytes = await deps.blob(recorded.repo, blob.data, SCREENSHOT_LIMITS.fileBytes);
  } catch (error) {
    deps.log("screenshot read failed", { job: job.data, blob: blob.data, error: error instanceof Error ? error.message : String(error) });
    return refuse(502, "GitHub could not serve this screenshot.");
  }
  if (!bytes) return refuse(404, "The screenshot is gone from the repository.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const png = parsePngStructure(bytes);
  if (sha256 !== recorded.sha256 || !png.ok) {
    deps.log("screenshot failed its check", { job: job.data, blob: blob.data, sha256: sha256 === recorded.sha256 ? "ok" : "mismatch", png: png.ok ? "ok" : png.reason });
    return refuse(502, "The screenshot GitHub served does not match the one recorded.");
  }
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      ...cached,
      "Content-Type": "image/png",
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": SCREENSHOT_POLICY,
      "Content-Disposition": "inline",
    },
  });
}
