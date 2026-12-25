// Runs the dashboard in development with the settings of the repo's .env.local: node scripts/dev.mjs [port]
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_PORT = "3001";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = process.argv[2] ?? DEFAULT_PORT;
// Sign-in works only on the address it is configured for, and a value set here wins over the file's.
process.env.BETTER_AUTH_URL = `http://localhost:${port}`;
if (existsSync(`${root}/.env.local`)) process.loadEnvFile(`${root}/.env.local`);

const next = spawn(process.execPath, [`${root}/apps/web/node_modules/next/dist/bin/next`, "dev", "-p", port], { cwd: `${root}/apps/web`, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => next.kill(signal));
next.once("close", (status) => process.exit(status ?? 0));
