import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "./run";

/** `--no-optional-locks` keeps `git status` from refreshing the index, which other people in this checkout use. */
const git = (...args: string[]) => spawnSync("git", ["--no-optional-locks", ...args], { cwd: REPO_ROOT, encoding: "utf8" }).stdout.trim();

export const gitState = () => ({ head: git("rev-parse", "HEAD"), dirty: String(git("status", "--porcelain").split("\n").filter(Boolean).length) });
