import type { SandboxId } from "@factory/core";
import { connectPlatform, type ExecOptions, type ExecResult, type SandboxClient } from "@factory/sandbox";
import { filesUnder, RUN_TS, runSync } from "@factory/testing";
import { afterAll, beforeAll, describe } from "@factory/testing/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { posix } from "node:path";
import { BUILD_SCRIPT } from "../../scripts/build";

const LIVE = process.env.VERCEL_LIVE_TESTS === "1";
const RUNNER = "runner";
/** The platform ends the sandbox after this, when the test process died before it could. */
const LIFETIME_SECONDS = 1_800;
const OPEN_TIMEOUT_MS = 600_000;

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** One shell command from its words, each passed as it is. */
export const command = (...words: string[]) => words.map(quote).join(" ");

export interface Machine {
  /** Runs a bash script as root in `/`. It never throws on an exit code. */
  exec(script: string, opts?: ExecOptions): Promise<ExecResult>;
  /** Like `exec`, but returns stdout and throws when the script fails. The client keeps only the end of a long output: use `read` for a big file. */
  root(script: string): Promise<string>;
  runner(script: string, cwd?: string): Promise<string>;
  /** Writes a file as root, 0644, in a directory that exists. */
  write(path: string, data: string | Uint8Array): Promise<void>;
  read(path: string): Promise<Uint8Array>;
  /** Copies a local file to `to`, or everything under a local folder into `to`, as root's and readable by all. */
  upload(from: string, to: string): Promise<void>;
  close(): Promise<void>;
}

/** Starts a sandbox of the agent image and runs `setup` in it. When either fails, nothing is left running. */
export async function openMachine(sandboxes: SandboxClient, label: string, setup: (machine: Machine) => Promise<void>): Promise<Machine> {
  const name = `${label}-${randomBytes(4).toString("hex")}`;
  let id: SandboxId | null = null;
  const running = () => {
    if (!id) throw new Error(`sandbox ${name} has not started`);
    return id;
  };
  const root = (script: string) => sandboxes.execOrThrow(running(), script);
  const write = (path: string, data: string | Uint8Array) => sandboxes.writeFile(running(), path, data);
  const machine: Machine = {
    exec: (script, opts) => sandboxes.exec(running(), script, opts),
    root,
    runner: (script, cwd = "/") => root(`cd ${quote(cwd)} && ${command("runuser", "-u", RUNNER, "--", "env", `HOME=/home/${RUNNER}`, "bash", "-c", script)}`),
    write,
    read: (path) => sandboxes.readFile(running(), path),
    async upload(from, to) {
      const files = statSync(from).isDirectory() ? filesUnder(from).map((file) => [`${from}/${file}`, `${to}/${file}`] as const) : [[from, to] as const];
      const dirs = [...new Set(files.map(([, target]) => posix.dirname(target)))];
      if (dirs.length > 0) await root(command("install", "-d", "-m", "0755", ...dirs));
      for (const [source, target] of files) await write(target, readFileSync(source));
    },
    async close() {
      try {
        if (id) await sandboxes.terminate(id);
      } finally {
        // A create whose answer was lost leaves a sandbox that only its name finds.
        for (const left of await sandboxes.listAll({ name })) await sandboxes.terminate(left.id);
      }
    },
  };
  try {
    ({ id } = await sandboxes.create({ name, source: { kind: "image" }, networkPolicy: { type: "deny-all" }, timeoutSeconds: LIFETIME_SECONDS }));
    await sandboxes.waitUntilRunning(id);
    await setup(machine);
    return machine;
  } catch (error) {
    await machine.close().catch((left: unknown) => console.error(`sandbox ${name} may run for ${LIFETIME_SECONDS} s more:`, left));
    throw error;
  }
}

/** Builds the driver bundle and the inspector on this machine and copies them to `dir`. */
export async function uploadDriver(machine: Machine, dir: string): Promise<void> {
  const dist = mkdtempSync(`${tmpdir()}/driver-live-`);
  try {
    const build = runSync([...RUN_TS, BUILD_SCRIPT, dist]);
    if (build.exitCode !== 0) throw new Error(`building the driver failed: ${build.stderr.toString()}`);
    await machine.upload(dist, dir);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
}

/** A suite that needs Linux, root and the agent's own user. It runs in a real sandbox, which costs money, only with VERCEL_LIVE_TESTS=1. */
export const describeLive = describe.skipIf(!LIVE);

/** One sandbox for the whole test file, which ends with the file. Without VERCEL_LIVE_TESTS=1 it starts nothing. */
export function liveMachine(label: string, setup: (machine: Machine) => Promise<void>): () => Machine {
  let machine: Machine | null = null;
  if (LIVE) {
    beforeAll(async () => {
      machine = await openMachine(await connectPlatform(process.env, "a live driver test").sandboxes(), label, setup);
    }, OPEN_TIMEOUT_MS);
    afterAll(() => machine?.close());
  }
  return () => {
    if (!machine) throw new Error("the live machine is not running");
    return machine;
  };
}
