import { type ReadRejection, SCREENSHOT_LIMITS } from "@factory/core";
import { lstatSync, type Stats } from "node:fs";

export function lstatOrNothing(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

export function statRejection(stat: Stats | undefined, acceptedBytes: number): Exclude<ReadRejection, "unreadable"> | null {
  if (!stat) return "missing";
  if (!stat.isFile()) return "not_regular";
  if (stat.size > SCREENSHOT_LIMITS.fileBytes) return "too_large";
  if (acceptedBytes + stat.size > SCREENSHOT_LIMITS.totalBytes) return "over_total";
  return null;
}
