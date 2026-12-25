import { execFileSync } from "node:child_process";

const run = (script) => execFileSync("pnpm", ["run", script], { stdio: "inherit" });

run("build:web");
// Only production owns the production database. The build has passed here, and the new version takes no requests yet.
if (process.env.VERCEL_ENV === "production") run("db:migrate");
else console.log(`No migration: VERCEL_ENV is ${process.env.VERCEL_ENV ?? "not set"}.`);
