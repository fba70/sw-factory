// Runs the test files whose path contains any of the arguments, or all of them: node scripts/test.mjs packages/core
import { spawn, spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const flags = process.argv.slice(2).filter((arg) => arg.startsWith("--"));
const filters = process.argv.slice(2).filter((arg) => !arg.startsWith("--")).map((arg) => arg.replace(/^\.\//, ""));
const files = globSync(["{apps,packages}/**/*.test.{ts,tsx}", "tests/**/*.test.ts"], { cwd: root, exclude: (path) => /(^|\/)(node_modules|\.next|dist)(\/|$)/.test(path) })
  .filter((file) => filters.length === 0 || filters.some((filter) => file.includes(filter)))
  .sort();
if (files.length === 0) {
  console.error(`no test file matches ${filters.join(" ")}`);
  process.exit(1);
}

// Only the database address leaves .env.local, so no other local setting changes what a test sees.
const env = { ...process.env, NODE_ENV: "test", TZ: "UTC", TSX_TSCONFIG_PATH: "apps/web/tsconfig.json" };
const skipDatabase = env.SKIP_DB_TESTS === "1";
if (!env.TEST_DATABASE_URL && !skipDatabase && existsSync(`${root}/.env.local`)) {
  process.loadEnvFile(`${root}/.env.local`);
  if (process.env.DATABASE_URL_UNPOOLED) env.TEST_DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;
}

const node = ["--import", "tsx", "--import", "./tests/load-markdown.mjs", "--import", "./tests/hermetic-git.ts", "--experimental-test-module-mocks", "--disable-warning=ExperimentalWarning", "--test", "--test-force-exit"];
/** Node reads each path as a glob and says nothing about one that matches no file, so each pattern is proved first. */
const asPattern = (file) => {
  const pattern = file.replace(/[[*?{]/g, "[$&]");
  if (globSync(pattern, { cwd: root }).join() !== file) throw new Error(`the test runner cannot name ${file}`);
  return pattern;
};
/** Runs one group and prints its output when it ends, so groups that run together do not mix their lines. */
const run = (name, group, concurrency) =>
  new Promise((resolve) => {
    if (group.length === 0) return resolve(0);
    const paths = group.map(asPattern);
    const child = spawn(process.execPath, [...node, `--test-concurrency=${concurrency}`, ...flags, ...paths], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    const output = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.once("close", (status) => {
      process.stdout.write(`\n=== ${name}: ${group.length} files ===\n${Buffer.concat(output)}`);
      resolve(status ?? 1);
    });
  });
const database = (...args) => {
  const { status, stdout } = spawnSync(process.execPath, ["--import", "tsx", "scripts/test-database.ts", ...args], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (status !== 0) process.exit(status ?? 1);
  return stdout.trim();
};

const mentions = (file, pattern) => pattern.test(readFileSync(`${root}/${file}`, "utf8"));
const onDatabase = files.filter((file) => mentions(file, /\b(describeDb|freshDatabase)\b/));
// A reader of the event log waits for every older transaction on the server, in any database, so these files run after
// the others and one at a time.
const readsInOrder = onDatabase.filter((file) => mentions(file, /\b(readJob|readJobFeed)\b/));
const cores = availableParallelism();
if (onDatabase.length > 0 && !skipDatabase && !env.TEST_DATABASE_URL) {
  console.error("The database suites need a Postgres server. Set TEST_DATABASE_URL to the direct Neon address (in CI: the repository secret of that name), or DATABASE_URL_UNPOOLED in .env.local. SKIP_DB_TESTS=1 skips them.");
  process.exit(1);
}
if (onDatabase.length > 0 && !skipDatabase) env.TEST_TEMPLATE_DATABASE = database("create");
let statuses;
try {
  statuses = await Promise.all([
    run("without a database", files.filter((file) => !onDatabase.includes(file)), Math.max(1, Math.floor(cores / 2) - 1)),
    run("on the database", onDatabase.filter((file) => !readsInOrder.includes(file)), cores),
  ]);
  statuses.push(await run("on the database, one at a time", readsInOrder, 1));
} finally {
  if (env.TEST_TEMPLATE_DATABASE) database("drop", env.TEST_TEMPLATE_DATABASE);
}
process.exit(statuses.find((status) => status !== 0) ?? 0);
