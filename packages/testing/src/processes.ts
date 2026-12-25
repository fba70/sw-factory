import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { globSync, statSync } from "node:fs";
import { text } from "node:stream/consumers";

export interface Finished {
  exitCode: number | null;
  stdout: Buffer;
  stderr: Buffer;
}

/** Runs a command to its end. It never throws: read `exitCode`. */
export function runSync([command, ...args]: readonly [string, ...string[]], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Finished {
  const { status, stdout, stderr, error } = spawnSync(command, args, { ...options, maxBuffer: 256 * 1024 * 1024 });
  return { exitCode: status, stdout: stdout ?? Buffer.alloc(0), stderr: stderr?.length ? stderr : Buffer.from(error?.message ?? "") };
}

/** Every regular file under `dir`, as paths relative to it, dotfiles included and links not followed. */
export const filesUnder = (dir: string): string[] =>
  globSync(["**/*", "**/.*", "**/.*/**/*", "**/.*/**/.*"], { cwd: dir }).filter((path) => statSync(`${dir}/${path}`, { throwIfNoEntry: false })?.isFile());

export const fileSize = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

export interface Running {
  child: ChildProcess;
  /** The exit code, or null when a signal ended it. */
  exited: Promise<number | null>;
  stdout: Promise<string>;
  stderr: Promise<string>;
}

/** Starts a command and collects its output. */
export function start([command, ...args]: readonly [string, ...string[]], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Running {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise<number | null>((resolve, reject) => child.once("error", reject).once("close", resolve));
  return { child, exited, stdout: text(child.stdout), stderr: text(child.stderr) };
}
