import { type RepoFullName, SCREENSHOT_LIMITS, SCREENSHOT_REF_PREFIX, type ScreenshotClaim, ScreenshotClaims, type ScreenshotName, ScreenshotReadout, type ScreenshotRejection, TurnId } from "@factory/core";
import { createHash } from "node:crypto";
import { z } from "zod";
import { blobSha } from "./changes";
import { type Fetch, GitHubError, GitSha, gitHubCall, type RetryPolicy, repoPath } from "./http";
import { type Secret, secretFinder } from "./push";
import { reencodePng } from "./png";
import { neutralize, ZWSP } from "./text";

export type InspectedShot = { file: ScreenshotName; caption: string; png: Uint8Array; sha256: string; bytes: number; width: number; height: number };
export type RejectedShot = { file: ScreenshotName; reason: ScreenshotRejection };
export type StoredShot = Omit<InspectedShot, "png"> & { blob_sha: string };

export type ScreenshotEvidence = { ref: string | null; commit_sha: string | null; shots: StoredShot[]; rejected: RejectedShot[] };

type SecretFinder = ReturnType<typeof secretFinder>;

function inspectShot({ file, caption }: ScreenshotClaim, readout: ScreenshotReadout, finders: readonly SecretFinder[], acceptedBytes: number): ScreenshotRejection | InspectedShot {
  const refused = readout.rejected.find((r) => r.file === file);
  if (refused) return refused.reason;
  const handed = readout.accepted.find((a) => a.file === file);
  if (!handed) return "missing";
  const clean = reencodePng(Buffer.from(handed.base64, "base64"));
  if (!clean.ok) return clean.reason;
  if (clean.png.length > SCREENSHOT_LIMITS.fileBytes) return "too_large";
  if (acceptedBytes + clean.png.length > SCREENSHOT_LIMITS.totalBytes) return "over_total";
  const png = Buffer.from(clean.png);
  if (finders.some((find) => find.inBytes(png) || find.inText(caption))) return "secret";
  return { file, caption, png: clean.png, sha256: createHash("sha256").update(png).digest("hex"), bytes: png.length, width: clean.width, height: clean.height };
}

export class InspectedScreenshots {
  private constructor(
    readonly shots: readonly InspectedShot[],
    readonly rejected: readonly RejectedShot[],
  ) {}

  static inspect(rawClaims: readonly ScreenshotClaim[], rawReadout: unknown, secrets: readonly Secret[]): InspectedScreenshots {
    const claims = ScreenshotClaims.parse(rawClaims);
    const readout = ScreenshotReadout.safeParse(rawReadout).data;
    if (!readout) return new InspectedScreenshots([], claims.map(({ file }) => ({ file, reason: "unreadable" })));
    const finders = secrets.map(secretFinder);
    const shots: InspectedShot[] = [];
    const rejected: RejectedShot[] = [];
    let acceptedBytes = 0;
    for (const claim of claims) {
      const verdict = inspectShot(claim, readout, finders, acceptedBytes);
      if (typeof verdict === "string") rejected.push({ file: claim.file, reason: verdict });
      else {
        acceptedBytes += verdict.bytes;
        shots.push(verdict);
      }
    }
    return new InspectedScreenshots(shots, rejected);
  }
}

export const inspectScreenshots = InspectedScreenshots.inspect;

const treePath = (index: number) => `${index + 1}.png`;
const screenshotUrl = (repo: RepoFullName, commitSha: string, index: number) => `https://github.com/${repo}/blob/${commitSha}/${treePath(index)}?raw=true`;

const Created = z.object({ sha: GitSha });
const Ref = z.object({ ref: z.string(), object: z.object({ sha: GitSha, type: z.string() }) });

export interface StoreInput {
  repo: RepoFullName;
  turn: TurnId;
  requestedAt: Date;
  botLogin: string;
  shots: InspectedScreenshots;
  retry?: RetryPolicy;
}

export type Stored = { ref: string; commit_sha: string; shots: StoredShot[] };

export async function storeScreenshots(fetchFn: Fetch, token: string, input: StoreInput): Promise<Stored> {
  const turn = TurnId.parse(input.turn);
  const call = <S extends z.ZodType>(method: "GET" | "POST", path: string, schema: S, body?: unknown) =>
    gitHubCall(fetchFn, { method, path: `${repoPath(input.repo)}/git${path}`, authorization: `token ${token}`, body }, schema, input.retry);
  const shots: StoredShot[] = [];
  for (const { png, ...shot } of input.shots.shots) {
    const bytes = Buffer.from(png);
    const expected = blobSha(bytes);
    const { sha } = await call("POST", "/blobs", Created, { content: bytes.toString("base64"), encoding: "base64" });
    if (sha !== expected) throw new Error(`GitHub stored blob ${sha}, expected ${expected}`);
    shots.push({ ...shot, blob_sha: sha });
  }
  const tree = await call("POST", "/trees", Created, { tree: shots.map((shot, index) => ({ path: treePath(index), mode: "100644", type: "blob", sha: shot.blob_sha })) });
  const person = { name: input.botLogin, email: `${input.botLogin}@users.noreply.github.com`, date: input.requestedAt.toISOString().replace(/\.\d{3}Z$/, "Z") };
  const commit = await call("POST", "/commits", Created, { message: `Screenshots for turn ${turn}`, tree: tree.sha, parents: [], author: person, committer: person });

  const ref = `${SCREENSHOT_REF_PREFIX}${turn}/${commit.sha}`;
  try {
    await call("POST", "/refs", Ref, { ref, sha: commit.sha });
  } catch (error) {
    if (!(error instanceof GitHubError && error.status === 422)) throw error;
    const existing = await existingRef(call, ref);
    if (existing === null) throw error;
    if (existing !== commit.sha) throw new Error(`${ref} in ${input.repo} points at ${existing}, not ${commit.sha}`);
  }
  return { ref, commit_sha: commit.sha, shots };
}

async function existingRef(call: <S extends z.ZodType>(method: "GET", path: string, schema: S) => Promise<z.output<S>>, ref: string): Promise<string | null> {
  const name = ref.slice("refs/".length).split("/").map(encodeURIComponent).join("/");
  try {
    return (await call("GET", `/ref/${name}`, Ref)).object.sha;
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  }
}

const INVISIBLE = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const AUTOLINK = /:\/\/|\bwww\./gi;

function captionText(caption: string, index: number): string {
  const line = caption.replace(/\s+/g, " ").replace(INVISIBLE, "").trim();
  if (!line) return `Screenshot ${index + 1}`;
  return neutralize(line)
    .replace(AUTOLINK, (link) => `${link}${ZWSP}`)
    .replace(/[\\`*_{}[\]()<>#+!|~&"']/g, "\\$&");
}

export function screenshotsMarkdown(repo: RepoFullName, commitSha: string, shots: readonly { caption: string }[]): string {
  if (shots.length === 0) return "";
  const items = shots.map(({ caption }, index) => {
    const text = captionText(caption, index);
    return `![${text}](${screenshotUrl(repo, commitSha, index)})\n_${index + 1}. ${text}_`;
  });
  return `### Screenshots\n\n${items.join("\n\n")}`;
}
