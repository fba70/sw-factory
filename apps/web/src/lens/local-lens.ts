import { createLens, type Lens, type LensOptions, type LensSlot } from "@factory/driver/lens";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const SANDBOX_ID = /^sbx-[0-9a-f]+$/;

const notFound = (sandboxId: string) => Object.assign(new Error(`sandbox ${sandboxId} not found`), { statusCode: 404 });

/**
 * The Lens's one sandbox call against the sandboxes the local workflow server keeps on disk, one `<root>/sandboxes/<id>.json`
 * each, as LocalSandboxApi writes them. A missing entry answers 404, which the Lens reads as an expired sandbox. The command sees
 * NODE_ENV, PATH, HOME and the entry's env, never the dashboard's own secrets.
 */
function localLensSandbox(root: string) {
  return {
    async exec(sandboxId: string, command: string, _owner?: undefined, signal?: AbortSignal): Promise<AsyncIterable<unknown>> {
      let env: Record<string, string>;
      try {
        if (!SANDBOX_ID.test(sandboxId)) throw notFound(sandboxId);
        env = (JSON.parse(readFileSync(join(root, "sandboxes", `${sandboxId}.json`), "utf8")) as { env: Record<string, string> }).env;
      } catch {
        throw notFound(sandboxId);
      }
      const minimal: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? root, ...env };
      const child = spawn("bash", ["-c", command], { cwd: root, env: minimal, stdio: ["ignore", "pipe", "pipe"], signal });
      const exited = new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? 137));
      });
      const [stdout, stderr, code] = await Promise.all([text(child.stdout), text(child.stderr), exited]);
      return (async function* () {
        yield { type: "output", stream: "stdout", data: stdout };
        yield { type: "output", stream: "stderr", data: stderr };
        yield { type: "exit", exit_code: code };
      })();
    },
  };
}

/** The workflow stores the in-sandbox path `/workspace/<key>`; the driver finds it under the local root's `workspace`, and so does this Lens. */
export function localLens(root: string, opts: LensOptions): Lens {
  const lens = createLens(localLensSandbox(root), opts);
  const at = (slot: LensSlot): LensSlot => ({ ...slot, workspace: slot.workspace.replace(/^\/workspace(?=\/|$)/, join(root, "workspace")) });
  return { diff: (slot) => lens.diff(at(slot)), tree: (slot, rev) => lens.tree(at(slot), rev), file: (slot, path, rev) => lens.file(at(slot), path, rev) };
}
