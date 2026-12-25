/**
 * Read-only views of the current run's database.
 *   db.ts jobs                 every job with its stage, driver and attempt
 *   db.ts job <job-id>         the job row, then its events in commit order
 *   db.ts cursors <job-id>     stream versions that repeat on a stream (must print nothing)
 *   db.ts rebuild-check        replays the projections and diffs them (exit 1 on a difference)
 *   db.ts sql "<query>"        any read query, with column names
 *   db.ts rows "<query>"       any read query, one row per line, columns split by |
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { REPO_ROOT, runEnv } from "./run";

let pool: pg.Pool | undefined;

/** The settings travel in `options`, which only Neon's direct address accepts. An idle connection does not keep a check alive. */
const reader = () =>
  (pool ??= new pg.Pool({
    connectionString: runEnv().DATABASE_URL_UNPOOLED,
    max: 2,
    allowExitOnIdle: true,
    options: "-c default_transaction_read_only=on -c statement_timeout=30000 -c jit=off",
  }));

/** Every value as Postgres prints it, so a boolean reads `t` or `f`. */
async function read(text: string, values: unknown[] = []): Promise<{ columns: string[]; rows: string[][] }> {
  const client = await reader().connect();
  try {
    await client.query("begin transaction read only");
    const { fields, rows } = await client.query<(string | null)[]>({ text, values, rowMode: "array", types: { getTypeParser: () => (value: string) => value } as unknown as pg.CustomTypesConfig });
    return { columns: fields.map((field) => field.name), rows: rows.map((row) => row.map((value) => value ?? "")) };
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

export const rows = async (query: string): Promise<string> => (await read(query)).rows.map((row) => row.join("|")).join("\n").trim();

export async function table(query: string, values: unknown[] = []): Promise<string> {
  const { columns, rows } = await read(query, values);
  return `${[columns, ...rows].map((row) => row.join(" | ")).join("\n")}\n(${rows.length} rows)\n`;
}

export async function jobText(job: string): Promise<string> {
  const { columns, rows } = await read("select * from jobs where id = $1", [job]);
  const events = await table("select seq, stream, stream_version as v, type, left(payload::text, 120) as payload, created_at from events where job = $1 order by tx, seq", [job]);
  return `${rows.map((row) => columns.map((name, i) => `${name}: ${row[i]}`).join("\n")).join("\n\n")}\n\n${events}`;
}

export const repeatedVersions = async (job: string): Promise<string> =>
  (await read("select stream, stream_version, count(*) from events where job = $1 group by 1, 2 having count(*) > 1", [job])).rows.map((row) => row.join("|")).join("\n");

export function rebuildCheck(): { exitCode: number; output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", "packages/db/src/cli.ts", "rebuild", "--check"], {
    cwd: REPO_ROOT,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...runEnv() },
    encoding: "utf8",
  });
  return { exitCode: status ?? 1, output: `${stdout}${stderr}` };
}

if (import.meta.main) {
  const [command, argument] = process.argv.slice(2);
  const print = (text: string) => void (text && console.log(text));
  if (command === "jobs") print(await table("select id, key, stage, driver, attempt, stage_at from jobs order by stage_at"));
  else if (command === "job" && argument) print(await jobText(argument));
  else if (command === "cursors" && argument) print(await repeatedVersions(argument));
  else if (command === "rows" && argument) print(await rows(argument));
  else if (command === "sql" && argument) print(await table(argument));
  else if (command === "rebuild-check") {
    const { exitCode, output } = rebuildCheck();
    print(output);
    process.exitCode = exitCode;
  } else {
    console.error(/\/\*\*\n([\s\S]*?) \*\//.exec(readFileSync(import.meta.filename, "utf8"))?.[1]?.replace(/^ \* ?/gm, ""));
    process.exitCode = 2;
  }
}
