import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export const REPO_ROOT = join(import.meta.dirname, "../../../..");
export const VERIFY_ROOT = join(REPO_ROOT, ".verify");
export const CURRENT = join(VERIFY_ROOT, "current");
export const RUN = "node --import tsx .claude/skills/verify";

export function runDir(): string {
  const dir = process.env.VERIFY_RUN_DIR ?? CURRENT;
  if (!existsSync(join(dir, "env"))) throw new Error(`no run at ${dir}. Start one with: ${RUN}/scripts/up.ts`);
  return realpathSync(dir);
}

/** The run's settings. They hold the address of a Neon database, so never print them. */
export const runEnv = (dir = runDir()): Record<string, string> =>
  Object.fromEntries([...readFileSync(join(dir, "env"), "utf8").matchAll(/^([A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function pidOf(dir: string, name: string): number | null {
  const file = join(dir, `${name}.pid`);
  return existsSync(file) ? Number(readFileSync(file, "utf8")) : null;
}

/** Stops the run's one-minute timer while a check writes its own readings, and starts it again at the end. */
export function withoutTimer(): () => void {
  const pid = pidOf(runDir(), "timer");
  if (pid === null || !alive(pid)) return () => {};
  process.kill(pid, "SIGSTOP");
  return () => void process.kill(pid, "SIGCONT");
}

/** Answers on one loopback port with web Responses, as a fake of an outside service. */
export async function serveOn(port: number, answer: (request: Request) => Response | Promise<Response>): Promise<{ port: number; stop: () => Promise<void> }> {
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const headers = Object.entries(incoming.headers).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)] as [string, string]]));
      const response = await answer(new Request(`http://127.0.0.1:${port}${incoming.url}`, { method: incoming.method ?? "GET", headers, ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}) }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    })().catch((error: unknown) => outgoing.writeHead(500).end(String(error)));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
