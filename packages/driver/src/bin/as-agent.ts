import { spawnSync } from "node:child_process";
import type { AgentUser } from "./shell";

export const searchPath = () => process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin";
export const asUser = (user: AgentUser | null) => (user ? { uid: user.uid, gid: user.gid } : {});

export type AgentRead = { readonly ok: true; readonly bytes: Buffer } | { readonly ok: false; readonly spawnError: Error | undefined; readonly stderr: string };

export function readAsAgent(path: string, max: number, user: AgentUser | null, timeoutMs: number): AgentRead {
  const result = spawnSync("head", ["-c", String(max), "--", path], { env: { PATH: searchPath() }, maxBuffer: max + 1024, timeout: timeoutMs, killSignal: "SIGKILL", ...asUser(user) });
  if (result.error || result.status !== 0) return { ok: false, spawnError: result.error, stderr: result.stderr?.toString() ?? "" };
  return { ok: true, bytes: result.stdout };
}
