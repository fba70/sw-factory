import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { spawn } from "node:child_process";
import { buffer } from "node:stream/consumers";
import { runSync } from "./processes";
import { serve, type TestServer } from "./serve";

const run = (cwd: string, ...args: string[]) => {
  const result = runSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};

export class GitHttpRepo {
  readonly dir = mkdtempSync(`${tmpdir()}/git-http-`);
  readonly token = `ghs_${randomBytes(18).toString("hex")}`;
  readonly requests: { authorized: boolean }[] = [];
  private readonly server: TestServer;

  constructor(
    readonly name: string,
    files: Record<string, string>,
    { branch = "main" }: { branch?: string } = {},
  ) {
    const work = `${this.dir}/work`;
    mkdirSync(work);
    run(work, "init", "-q", "-b", branch);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(`${work}/${path}`), { recursive: true });
      writeFileSync(`${work}/${path}`, content);
    }
    run(work, "add", "-A");
    run(work, "commit", "-q", "-m", "initial");
    run(this.dir, "clone", "-q", "--bare", work, `${name}.git`);
    const expected = `Basic ${Buffer.from(`x-access-token:${this.token}`).toString("base64")}`;
    this.server = serve(async (request) => {
      const authorized = request.headers.get("authorization") === expected;
      this.requests.push({ authorized });
      if (!authorized) return new Response("", { status: 401, headers: { "www-authenticate": 'Basic realm="test"' } });
      return this.backend(request);
    });
  }

  commit(files: Record<string, string>, message = "a commit on main"): string {
    const work = `${this.dir}/work`;
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(`${work}/${path}`), { recursive: true });
      writeFileSync(`${work}/${path}`, content);
    }
    run(work, "add", "-A");
    run(work, "commit", "-q", "-m", message);
    run(work, "push", "-q", `${this.dir}/${this.name}.git`, "HEAD:main");
    return this.head;
  }

  get head(): string {
    return run(`${this.dir}/${this.name}.git`, "rev-parse", "main");
  }

  get cloneUrl(): string {
    return `http://x-access-token:${this.token}@127.0.0.1:${this.server.port}/${this.name}.git`;
  }

  private async backend(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const child = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env.PATH ?? "",
        GIT_PROJECT_ROOT: this.dir,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers.get("content-type") ?? "",
        REMOTE_USER: "x-access-token",
      } as Record<string, string> as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "inherit"],
    });
    child.stdin.on("error", () => {}).end(Buffer.from(await request.arrayBuffer()));
    const out = await buffer(child.stdout);
    const split = out.indexOf("\r\n\r\n");
    const headers = new Headers();
    let status = 200;
    for (const line of out.subarray(0, split).toString().split("\r\n")) {
      const colon = line.indexOf(":");
      const name = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      if (name.toLowerCase() === "status") status = Number(value.split(" ")[0]);
      else headers.append(name, value);
    }
    return new Response(out.subarray(split + 4), { status, headers });
  }

  dispose(): void {
    this.server.stop();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
