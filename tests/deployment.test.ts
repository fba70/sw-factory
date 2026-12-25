import { expect, test } from "@factory/testing/test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const vercel = JSON.parse(read("apps/web/vercel.json")) as { buildCommand: string; crons: { path: string; schedule: string }[] };
const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;

const sources = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !/(^|\/)(node_modules|\.well-known)\//.test(file))
    .map((file) => `${dir}/${file}`);

test("each cron job calls a route that exists and asks for the cron secret", () => {
  expect(vercel.crons.map((cron) => cron.schedule)).toEqual(["* * * * *"]);
  for (const { path } of vercel.crons) expect(read(`apps/web/src/app${path}/route.ts`)).toContain("CRON_SECRET");
});

test("the build command is a script of this repo, and only a production build migrates", () => {
  const script = /pnpm run (\S+)$/.exec(vercel.buildCommand)?.[1] ?? "";
  expect(scripts[script]).toBe("node scripts/build-vercel.mjs");
  expect(existsSync(join(ROOT, "scripts/build-vercel.mjs"))).toBe(true);
  expect(read("scripts/build-vercel.mjs")).toMatch(/if \(process\.env\.VERCEL_ENV === "production"\) run\("db:migrate"\)/);
});

/** Set by a platform, a tool, a test or the factory itself, never by the person who deploys. */
const NOT_A_SETTING =
  /^(NODE_ENV|NEXT_RUNTIME|PATH|HOME|TMPDIR|LANG|VERCEL|VERCEL_ENV|VERCEL_OIDC_TOKEN|VERCEL_LIVE_TESTS|WORKFLOW_\w+|FAKE_\w+|FACTORY_LOCAL_\w+|TEST_\w+|SKIP_DB_TESTS|FACTORY_(AGENT_COMMAND|AGENT_USER|WORKSPACE_ROOT|CREDS_ROOT|CANCEL_GRACE_MS|ACP_RECORD))$/;

test("every setting the code reads is in .env.example", () => {
  const code = ["apps/web/src", ...readdirSync(join(ROOT, "packages")).filter((name) => existsSync(join(ROOT, "packages", name, "src"))).map((name) => `packages/${name}/src`)].flatMap(sources).map(read).join("\n");
  const used = new Set([...code.matchAll(/\benv(?:\.|\(")([A-Z][A-Z0-9_]+)/g)].map((match) => match[1]!).filter((name) => !NOT_A_SETTING.test(name)));
  const documented = new Set([...read(".env.example").matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]!));
  expect(used.size).toBeGreaterThan(10);
  expect([...used].filter((name) => !documented.has(name)).sort()).toEqual([]);
});
