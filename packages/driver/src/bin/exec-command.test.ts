import { expect, test } from "@factory/testing/test";
import { setTimeout as sleep } from "node:timers/promises";
import { command, describeLive, liveMachine, uploadDriver } from "../testing/live-machine";

const DIST = "/srv/factory/driver/test";
let calls = 0;
const freshId = () => `cmd_${"abcdefghijklmnopqrstuvwxyz234567"[calls++ % 32]!.repeat(24)}`;

let uid = "";
let gid = "";
const machine = liveMachine("exec-command", async (machine) => {
  await uploadDriver(machine, DIST);
  await machine.root("install -d -o runner -g runner /workspace/demo && ln -s /root /workspace/link");
  [uid = "", gid = ""] = (await machine.root("id -u runner; id -g runner")).trim().split("\n");
});
const root = (script: string) => machine().root(script);

const execArgs = (text: string, opts: { workspace?: string; wallMs?: number; id?: string }) => [
  opts.id ?? freshId(),
  opts.workspace ?? "/workspace/demo",
  Buffer.from(text).toString("base64"),
  ...(opts.wallMs ? ["--wall-ms", String(opts.wallMs)] : []),
];

const driverCommand = (verb: string, args: string[], env: string[] = []) => command("env", "ROOT_SECRET=hunter2", ...env, "node", `${DIST}/driver.mjs`, verb, ...args);

/** The time is taken inside the sandbox, so the network does not count. It travels as the last line of stderr. */
async function driver(verb: string, args: string[], env: string[] = []) {
  const timed = `started=$(date +%s%3N); ${driverCommand(verb, args, env)}; code=$?; printf '\\n%s' "$(($(date +%s%3N) - started))" >&2; exit "$code"`;
  const { exitCode, stdout, stderr } = await machine().exec(timed, { timeoutMs: 60_000 });
  const end = stderr.lastIndexOf("\n");
  return { code: exitCode, stdout, stderr: stderr.slice(0, end), ms: Number(stderr.slice(end + 1)) };
}

const execCommand = (text: string, opts: { workspace?: string; wallMs?: number; env?: string[]; id?: string } = {}) => driver("exec-command", execArgs(text, opts), opts.env);

const LIVE = `const fs = require("fs");
for (const pid of fs.readdirSync("/proc").filter((name) => /^\\d+$/.test(name))) {
  try {
    const stat = fs.readFileSync("/proc/" + pid + "/stat", "latin1");
    if (stat.slice(stat.lastIndexOf(")") + 2)[0] === "Z") continue;
    console.log(pid + " " + fs.readFileSync("/proc/" + pid + "/cmdline", "latin1").split("\\0").join(" ").trim());
  } catch {}
}`;

const live = async () =>
  (await root(command("node", "-e", LIVE)))
    .trim()
    .split("\n")
    .map((line) => ({ pid: Number(line.slice(0, line.indexOf(" "))), args: line.slice(line.indexOf(" ") + 1) }));

const sleeps = async () =>
  (await live())
    .map((p) => p.args)
    .filter((args) => /^sleep 3\d{3}$/.test(args))
    .sort();

const killSleeps = async () => {
  for (const p of (await live()).filter((p) => /^sleep 3\d{3}$/.test(p.args))) await root(`kill -9 ${p.pid} || true`);
};

async function until(check: () => Promise<boolean>, ms = 30_000) {
  for (const end = Date.now() + ms; !(await check()); await sleep(100)) if (Date.now() > end) throw new Error("timed out waiting");
}

describeLive("driver exec-command as root in a real sandbox", () => {
  test("runs as the agent uid and never root, the environment holds PATH, HOME and the command's marker only, and a 3 s command is killed at a 2 s wall (120 s in production)", async () => {
    const who = await execCommand(
      [
        "echo uid=$(id -u) groups=$(id -G) cwd=$(pwd) stdin=$(readlink /proc/$$/fd/0)",
        "echo spawned=$(awk '/^Uid:/ {print $2\",\"$3\",\"$4\",\"$5}' /proc/$PPID/status) $(awk '/^Groups:/ {$1=\"\"; print \"supplementary=[\"$0\"]\"}' /proc/$PPID/status)",
        "tr '\\0' '\\n' < /proc/$PPID/environ | sort | sed 's/^/env /'",
        "echo to-stderr >&2",
        "exit 7",
      ].join("\n"),
    );
    expect(who.code).toBe(7);
    expect(who.stderr).toBe("to-stderr\n");
    const lines = who.stdout.trim().split("\n");
    expect(lines[0]).toBe(`uid=${uid} groups=${gid} cwd=/workspace/demo stdin=/dev/null`);
    expect(lines[1], "timeout, the process the verb spawned, has the agent's uid everywhere and no supplementary group").toBe(`spawned=${Array(4).fill(uid).join(",")} supplementary=[]`);
    expect(lines.slice(2)).toEqual([expect.stringMatching(/^env FACTORY_COMMAND=cmd_[a-z2-7]{24}$/), `env HOME=/home/runner`, expect.stringMatching(/^env PATH=\/\S+$/)]);

    const wall = await execCommand("echo start; sleep 3; echo late", { wallMs: 2_000 });
    expect(wall).toMatchObject({ code: 124, stdout: "start\n" });
    expect(wall.ms).toBeGreaterThanOrEqual(2_000);
    expect(wall.ms).toBeLessThan(3_000);

    const stubborn = await execCommand("trap '' TERM; echo start; sleep 30", { wallMs: 1_000 });
    expect(stubborn, "a command that ignores TERM is killed 5 s after the wall").toMatchObject({ code: 137, stdout: "start\n" });
    expect(stubborn.ms).toBeGreaterThanOrEqual(6_000);
    expect(stubborn.ms).toBeLessThan(9_000);
  }, 60_000);

  test("refuses to run as root, and refuses a workspace that is a link, before anything runs", async () => {
    const tmp = await root("ls -A /tmp");
    const asRoot = await execCommand("touch /tmp/ran-as-root", { env: ["FACTORY_AGENT_USER="] });
    expect(asRoot.code).not.toBe(0);
    expect(asRoot.stderr).toContain("never runs as root");
    const linked = await execCommand("touch /tmp/ran-in-link", { workspace: "/workspace/link" });
    expect(linked.code).toBe(2);
    expect(linked.stderr).toContain("not a directory");
    expect(await root("ls -A /tmp")).toBe(tmp);
    expect(tmp).not.toContain("ran-");
  }, 30_000);

  test("a command id runs at most once, even when the exec is repeated", async () => {
    const id = freshId();
    expect(await execCommand("echo ran >> /workspace/demo/once.log", { id })).toMatchObject({ code: 0 });
    const again = await execCommand("echo ran >> /workspace/demo/once.log", { id });
    expect(again.code).toBe(4);
    expect(again.stderr).toContain("runs at most once");
    expect(await root("cat /workspace/demo/once.log")).toBe("ran\n");
    expect((await root("stat -c %U:%a /srv/factory/commands")).trim(), "the markers are root's alone").toBe("root:700");
  }, 30_000);

  test("passes the text through unquoted, and a background process holding the output does not hold the exec", async () => {
    const text = `printf '%s\\n' "it's \\"quoted\\" $HOME" '$(no expansion)'\nsleep 20 &\necho done`;
    const quoted = await execCommand(text);
    expect(quoted).toMatchObject({ code: 0, stdout: `it's "quoted" /home/runner\n$(no expansion)\ndone\n` });
    expect(quoted.ms).toBeLessThan(5_000);
  }, 30_000);

  test("nothing the command started outlives it, in any session or group, and an agent process it did not start lives on", async () => {
    await killSleeps();
    await root("setsid -f runuser -u runner -- setsid sleep 3001 </dev/null >/dev/null 2>&1");
    await until(async () => (await sleeps()).length === 1);
    const ended = await execCommand("setsid sleep 3002 </dev/null >/dev/null 2>&1 &\nnohup sleep 3003 >/dev/null 2>&1 &\nsleep 3004 &\necho done");
    expect(ended).toMatchObject({ code: 0, stdout: "done\n" });
    const walled = await execCommand("setsid sleep 3005 </dev/null >/dev/null 2>&1 &\nsleep 30", { wallMs: 1_000 });
    expect(walled.code).toBe(124);
    expect(await sleeps()).toEqual(["sleep 3001"]);
  }, 30_000);

  test("stop-command kills a command whose driver was killed, and a stopped or never-run id never runs after", async () => {
    await killSleeps();
    const id = freshId();
    const orphaned = machine().exec(driverCommand("exec-command", execArgs("setsid sleep 3011 </dev/null >/dev/null 2>&1 &\nsleep 3012", { id })));
    orphaned.catch(() => {});
    await until(async () => (await sleeps()).length === 2);
    const drivers = (await live()).filter((p) => p.args.startsWith("node ") && p.args.includes(`exec-command ${id}`));
    expect(drivers).toHaveLength(1);
    for (const p of drivers) await root(`kill -9 ${p.pid}`);
    await orphaned;
    expect(await sleeps(), "a killed driver leaves its command running").toEqual(["sleep 3011", "sleep 3012"]);

    expect(await driver("stop-command", [id])).toMatchObject({ code: 0 });
    expect(await sleeps()).toEqual([]);
    expect(await execCommand("echo ran >> /workspace/demo/stopped.log", { id })).toMatchObject({ code: 4 });

    const repeated = freshId();
    const first = machine().exec(driverCommand("exec-command", execArgs("sleep 3013", { id: repeated })));
    first.catch(() => {});
    await until(async () => (await sleeps()).length === 1);
    expect(await execCommand("sleep 3014", { id: repeated }), "an exec the API repeated answers 4").toMatchObject({ code: 4 });
    expect(await sleeps(), "and stops the run its lost stream started, so the command's end holds no live process").toEqual([]);
    await first;

    const never = freshId();
    expect(await driver("stop-command", [never])).toMatchObject({ code: 0 });
    expect(await execCommand("echo ran >> /workspace/demo/stopped.log", { id: never })).toMatchObject({ code: 4 });
    expect(await root("ls /workspace/demo")).not.toContain("stopped.log");
  }, 60_000);
});
