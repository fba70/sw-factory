import { type ReadRejection, SCREENSHOT_LIMITS, type ScreenshotClaim } from "@factory/core";
import { closeSync, openSync, readSync } from "node:fs";
import { lstatOrNothing, statRejection } from "../screenshot-stat";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIB = 1024 * 1024;

type Problem = ReadRejection | "not_png";

const FIX: { readonly [P in Problem]: (file: string, dir: string) => string } = {
  missing: (file, dir) => `${file} is not in ${dir}. Save it there, then call request_pr again.`,
  not_regular: (file, dir) => `${file} in ${dir} is not a regular file. Save the PNG itself there, not a link, a directory or a device.`,
  too_large: (file) => `${file} is over ${SCREENSHOT_LIMITS.fileBytes / MIB} MiB. Save a smaller screenshot, such as a narrower window.`,
  over_total: (file) => `${file} takes the screenshots over ${SCREENSHOT_LIMITS.totalBytes / MIB} MiB together. Leave some out or save smaller ones.`,
  unreadable: (file, dir) => `${file} in ${dir} could not be read. Save it again, readable by you.`,
  not_png: (file) => `${file} does not start with the PNG signature. Save it as a PNG.`,
};

function contentProblem(path: string): Problem | null {
  const head = Buffer.alloc(PNG_SIGNATURE.length);
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return "unreadable";
  }
  try {
    return readSync(fd, head, 0, head.length, 0) === head.length && head.equals(PNG_SIGNATURE) ? null : "not_png";
  } catch {
    return "unreadable";
  } finally {
    closeSync(fd);
  }
}

export function screenshotIssue(dir: string | undefined, claims: readonly ScreenshotClaim[]): string | null {
  if (claims.length === 0) return null;
  if (!dir) return "request_pr refused: screenshots are not available in this turn. Call request_pr again without screenshots.";
  let acceptedBytes = 0;
  for (const { file } of claims) {
    const path = `${dir}/${file}`;
    const stat = lstatOrNothing(path);
    const problem: Problem | null = statRejection(stat, acceptedBytes) ?? contentProblem(path);
    if (problem) return `request_pr refused: ${FIX[problem](file, dir)}`;
    acceptedBytes += stat?.size ?? 0;
  }
  return null;
}
