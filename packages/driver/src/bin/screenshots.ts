import { type ReadRejection, type TurnId, SCREENSHOT_LIMITS, ScreenshotName, ScreenshotReadout } from "@factory/core";
import { spawnSync } from "node:child_process";
import { realpathSync, type Stats } from "node:fs";
import { basename, dirname } from "node:path";
import { z } from "zod";
import { screenshotDir } from "../protocol";
import { lstatOrNothing, statRejection } from "../screenshot-stat";
import { asUser, readAsAgent, searchPath } from "./as-agent";
import type { AgentUser } from "./shell";

const READ_TIMEOUT_MS = 30_000;

export const ScreenshotNames = z
  .array(ScreenshotName)
  .min(1)
  .max(SCREENSHOT_LIMITS.count)
  .refine((names) => new Set(names).size === names.length, "name each file once");

const EMPTY_DIR_AS_AGENT = `set -eu
umask 077
mkdir -p -- "$1"
if [ -L "$1" ] || [ -L "\${1%/*}" ]; then echo "$1 is reached through a link" >&2; exit 3; fi
chmod 0700 "$1"
find "$1" -mindepth 1 -delete`;

export type DirPreparation = { readonly ok: true } | { readonly ok: false; readonly error: string };

export function prepareScreenshotDir(checkout: string, turn: TurnId, user: AgentUser | null): DirPreparation {
  const dir = screenshotDir(checkout, turn);
  const result = spawnSync("sh", ["-c", EMPTY_DIR_AS_AGENT, "sh", dir], { env: { PATH: searchPath() }, timeout: READ_TIMEOUT_MS, killSignal: "SIGKILL", ...asUser(user) });
  if (result.status !== 0) return { ok: false, error: result.error?.message ?? result.stderr.toString().trim().slice(-1_000) };
  return dirRejection(checkout, turn) ? { ok: false, error: `${dir} is reached through a link` } : { ok: true };
}

const isRealScreenshotDir = (checkout: string, turn: TurnId) =>
  realpathSync(screenshotDir(checkout, turn)) === screenshotDir(`${realpathSync(dirname(checkout))}/${basename(checkout)}`, turn);

function dirRejection(checkout: string, turn: TurnId): ReadRejection | null {
  const stat = lstatOrNothing(screenshotDir(checkout, turn));
  if (!stat) return "missing";
  try {
    return stat.isDirectory() && isRealScreenshotDir(checkout, turn) ? null : "not_regular";
  } catch {
    return "not_regular";
  }
}

const sameFile = (a: Stats, b: Stats | undefined) => b !== undefined && b.isFile() && a.ino === b.ino && a.dev === b.dev && a.size === b.size;

export function readScreenshots(checkout: string, turn: TurnId, names: readonly ScreenshotName[], user: AgentUser | null): ScreenshotReadout {
  const readout: ScreenshotReadout = { accepted: [], rejected: [] };
  const dir = screenshotDir(checkout, turn);
  const refused = dirRejection(checkout, turn);
  if (refused) return { accepted: [], rejected: names.map((file) => ({ file, reason: refused })) };
  let acceptedBytes = 0;
  for (const file of names) {
    const path = `${dir}/${file}`;
    const before = lstatOrNothing(path);
    const rejection = statRejection(before, acceptedBytes);
    if (rejection || !before) {
      readout.rejected.push({ file, reason: rejection ?? "missing" });
      continue;
    }
    const read = readAsAgent(path, SCREENSHOT_LIMITS.fileBytes + 1, user, READ_TIMEOUT_MS);
    const bytes = read.ok ? read.bytes : null;
    if (!bytes || bytes.length !== before.size || !sameFile(before, lstatOrNothing(path))) {
      readout.rejected.push({ file, reason: "unreadable" });
      continue;
    }
    acceptedBytes += bytes.length;
    readout.accepted.push({ file, base64: bytes.toString("base64") });
  }
  return ScreenshotReadout.parse(readout);
}
