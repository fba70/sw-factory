import { type LoginProviderId, TurnId } from "@factory/core";
import { type AgentEvent, parseLine } from "@factory/events";
import { expect, test } from "@factory/testing/test";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { command, describeLive, liveMachine, uploadDriver } from "../testing/live-machine";
import { CREDS_ROOT, DRIVER_PROTOCOL, LOGIN_FILE_ABSENT, readLoginFileCommand, type TurnInput, turnPaths } from "../protocol";
import { HOSTILE_AGENT } from "./fixtures/root";
import { TURN_LIMITS } from "./limits";

const ROOT = "/srv/factory";
const BUNDLE = `${ROOT}/driver/test`;
const FIXTURES = "/fixtures";
/** The sandbox may give root a hard open file limit below the turn's target. With a higher one, the target decides what the agent gets. */
const ROOMY = ["prlimit", `--nofile=1024:${TURN_LIMITS.agentOpenFiles * 8}`, "--"];

let runnerUid = "";
const machine = liveMachine("contained", async (machine) => {
  await uploadDriver(machine, BUNDLE);
  await machine.upload(dirname(HOSTILE_AGENT), FIXTURES);
  await machine.root(`install -d -m 0755 ${ROOT}/turns && install -d -o runner -g runner /workspace/demo`);
  runnerUid = (await machine.root("id -u runner")).trim();
});
const asRoot = (script: string) => machine().root(script);
const asRunner = (script: string) => machine().runner(script);
const writeStop = (control: string) => machine().write(`${control}/0001.json`, JSON.stringify({ type: "stop", control_id: "c1", reason: "job_stopped" }));

let n = 0;
async function runHostile(mode: string, env: string[] = [], launcher: string[] = [], over: Partial<TurnInput> = {}, args: string[] = []) {
  const turn = TurnId.parse(`turn_contained_${n++}`);
  const paths = turnPaths(ROOT, turn);
  const input: TurnInput = { protocol: DRIVER_PROTOCOL, turn_id: turn, input_id: turn, prompt: "p", resume: null, cwd: "/workspace/demo", model: null, harness: "claude", auth: { kind: "gateway" }, ...over };
  await asRoot(`install -d -m 0755 ${paths.dir} ${paths.control}`);
  await machine().write(paths.input, JSON.stringify(input));
  const agent = JSON.stringify(["node", `${FIXTURES}/hostile-agent.mjs`, mode, ...args]);
  const started = await asRoot(command("env", `FACTORY_AGENT_COMMAND=${agent}`, ...env, ...launcher, "node", `${BUNDLE}/driver.mjs`, "start", turn));
  expect(JSON.parse(started)).toMatchObject({ kind: "started" });
  return { paths, events: () => readEvents(paths.log) };
}

async function readEvents(log: string): Promise<AgentEvent[]> {
  if ((await machine().exec(`test -f ${log}`)).exitCode !== 0) return [];
  return Buffer.from(await machine().read(log))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const parsed = parseLine(line);
      return parsed.kind === "event" ? [parsed.event] : [];
    });
}

async function finished(events: () => Promise<AgentEvent[]>, ms: number): Promise<AgentEvent[]> {
  const end = Date.now() + ms;
  for (;;) {
    const all = await events();
    if (all.at(-1)?.type === "driver.finished") return all;
    if (Date.now() > end) throw new Error(`no driver.finished within ${ms} ms; last: ${JSON.stringify(all.at(-1))}`);
    await sleep(250);
  }
}

const runnerProcesses = async () =>
  Number(
    await asRoot(
      `node -e 'const fs=require("fs");console.log(fs.readdirSync("/proc").filter(p=>/^\\d+$/.test(p)).filter(p=>{try{return /^Uid:\\s+${runnerUid}\\s/m.test(fs.readFileSync("/proc/"+p+"/status","utf8"))}catch{return false}}).length)'`,
    ),
  );

async function idleAgentLimits(launcher = ROOMY) {
  const { paths, events } = await runHostile("idle", ["FACTORY_CANCEL_GRACE_MS=200"], launcher);
  const end = Date.now() + 30_000;
  while ((await asRoot(`test -s ${paths.agentPid} && echo y || true`)).trim() !== "y") {
    if (Date.now() > end) throw new Error("no agent.pid");
    await sleep(100);
  }
  const { pgid } = JSON.parse(await asRoot(`cat ${paths.agentPid}`)) as { pgid: number };
  const limits = await asRoot(`cat /proc/${pgid}/limits`);
  await writeStop(paths.control);
  return { limits, all: await finished(events, 30_000) };
}

describeLive("the agent contained by Linux rlimits as its own user, with the driver as root in a real sandbox", () => {
  test("the agent runs under the turn's process, file size and open file limits", async () => {
    const { limits } = await idleAgentLimits();
    expect(limits).toMatch(new RegExp(`Max processes\\s+${TURN_LIMITS.agentTasks}\\s+${TURN_LIMITS.agentTasks}\\s`));
    expect(limits).toMatch(new RegExp(`Max file size\\s+${TURN_LIMITS.agentFileBytes}\\s+${TURN_LIMITS.agentFileBytes}\\s`));
    expect(limits).toMatch(new RegExp(`Max open files\\s+${TURN_LIMITS.agentOpenFiles}\\s+${TURN_LIMITS.agentOpenFiles}\\s`));
  }, 180_000);

  test("a hard open file limit below the turn's target lowers the agent's limit instead of failing its start", async () => {
    const hard = TURN_LIMITS.agentOpenFiles / 4;
    const { limits, all } = await idleAgentLimits(["prlimit", `--nofile=1024:${hard}`, "--"]);
    expect(limits).toMatch(new RegExp(`Max open files\\s+${hard}\\s+${hard}\\s`));
    expect(limits).toMatch(new RegExp(`Max processes\\s+${TURN_LIMITS.agentTasks}\\s+${TURN_LIMITS.agentTasks}\\s`));
    expect(all.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "stopped", stopped_by: "c1" } });
  }, 180_000);

  test("sweep kills what the last turn left running, and the start after it keeps what began since", async () => {
    const { paths } = await runHostile("idle");
    await writeStop(paths.control);
    await finished(() => readEvents(paths.log), 45_000);
    const spawnAsRunner = (marker: string) => asRunner(`setsid sleep ${marker} >/dev/null 2>&1 < /dev/null & echo started`);
    const running = async (marker: string) => (await asRoot(`cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' | grep -q 'slee[p] ${marker}' && echo yes || echo no`)).trim();

    await spawnAsRunner("4001");
    expect(await running("4001")).toBe("yes");
    await asRoot(`node ${BUNDLE}/driver.mjs sweep turn_contained_${n}`);
    expect(await running("4001"), "left from before the sweep").toBe("no");
    await spawnAsRunner("4002");
    const next = await runHostile("report_flood");
    await finished(next.events, 30_000);
    expect(await running("4002"), "a start command's process").toBe("yes");

    await finished((await runHostile("report_flood")).events, 30_000);
    expect(await running("4002"), "a turn without a sweep clears it").toBe("no");
  }, 300_000);

  test("a report flood ends the turn at the report cap", async () => {
    const { events } = await runHostile("report_flood");
    const all = await finished(events, 30_000);
    expect(all.filter((e) => e.type === "stage.reported")).toHaveLength(TURN_LIMITS.reports);
    expect(all.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "error", error: `the agent sent more than ${TURN_LIMITS.reports} reports` } });
  }, 180_000);

  test("a file credential is written 0600 as runner before spawn, in a 0700 dir of runner's, and never reaches the log", async () => {
    const login = JSON.stringify({ tokens: { access_token: `at-${"x".repeat(40)}` } });
    const file = `${CREDS_ROOT}/codex/auth.json`;
    const { events } = await runHostile("creds", [], [], { harness: "codex", auth: { kind: "file", text: login } }, [file]);
    const all = await finished(events, 30_000);
    const seen = all.flatMap((e) => (e.type === "agent.message" ? [e.payload.text] : [])).join("");
    expect(seen).toBe(`uid=${runnerUid} self=${runnerUid} mode=600 dir=700 dir_uid=${runnerUid} anthropic=0 text={"tokens":{"access_token":"[redacted]"}}`);
    expect((await asRoot(`stat -c '%U %a' ${CREDS_ROOT}/codex ${file}`)).trim().split("\n")).toEqual(["runner 700", "runner 600"]);
    expect(all.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "end_turn" } });
  }, 180_000);

  test("a symlink the agent plants in its creds dir is removed, never followed: root neither chmods, chowns nor writes through it", async () => {
    await asRoot("install -d -m 0755 /opt/target && echo root > /opt/target/keep && echo root > /opt/target-file");
    const before = await asRoot("stat -c '%U %a %s' /opt/target /opt/target/keep /opt/target-file");
    const login = JSON.stringify({ tokens: { access_token: `at-${"y".repeat(40)}` } });
    const codexFile = `${CREDS_ROOT}/codex/auth.json`;
    const codex = () => runHostile("creds", [], [], { harness: "codex", auth: { kind: "file", text: login } }, [codexFile]);
    await finished((await codex()).events, 30_000);
    await asRunner(`rm -rf ${CREDS_ROOT}/codex/sessions && ln -s /opt/target ${CREDS_ROOT}/codex/sessions`);
    const dirTurn = await finished((await codex()).events, 30_000);

    await asRunner(`ln -sf /opt/target-file ${codexFile} && node -e 'for (let i = 1; i < 32768; i++) require("fs").symlinkSync("/opt/target-file", "${codexFile}." + i)'`);
    const fileTurn = await finished((await codex()).events, 30_000);

    expect(await asRoot("stat -c '%U %a %s' /opt/target /opt/target/keep /opt/target-file")).toBe(before);
    expect(await asRoot("ls /opt/target && cat /opt/target-file")).toBe("keep\nroot\n");
    for (const all of [dirTurn, fileTurn]) expect(all.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "end_turn" } });
    expect((await asRoot(`find ${CREDS_ROOT}/codex -type l | wc -l`)).trim()).toBe("0");
    expect((await asRoot(`stat -c '%U %a %F' ${codexFile}`)).trim()).toBe("runner 600 regular file");
  }, 300_000);

  test("a hard link to a root file the agent plants in its creds dir neither bricks the next turn nor changes the file", async () => {
    await asRoot("echo root > /opt/shared && chmod 0666 /opt/shared");
    const before = await asRoot("stat -c '%U %a %s' /opt/shared");
    const login = JSON.stringify({ tokens: { access_token: `at-${"z".repeat(40)}` } });
    const codex = () => runHostile("creds", [], [], { harness: "codex", auth: { kind: "file", text: login } }, [`${CREDS_ROOT}/codex/auth.json`]);
    await finished((await codex()).events, 30_000);
    await asRunner(`ln /opt/shared ${CREDS_ROOT}/codex/planted`);
    const next = await finished((await codex()).events, 30_000);
    expect(next.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "end_turn" } });
    expect(await asRoot("stat -c '%U %a %s' /opt/shared")).toBe(before);
    expect((await asRoot(`ls -A ${CREDS_ROOT}/codex`)).trim()).toBe("auth.json");
  }, 180_000);

  test("root reads a login file back as runner, so a link the agent plants never reaches a file only root can read", async () => {
    await asRoot("echo root-only > /opt/secret && chmod 600 /opt/secret && install -d -m 0700 /opt/secret-dir && echo root-only > /opt/secret-dir/auth.json");
    const login = JSON.stringify({ tokens: { access_token: `at-${"z".repeat(40)}` } });
    const readBack = async (provider: LoginProviderId) => {
      const read = await machine().exec(command("sh", "-c", readLoginFileCommand(CREDS_ROOT, provider, "runner")));
      return { status: read.exitCode, stdout: read.stdout };
    };
    const fileTurn = async (provider: LoginProviderId, file: string) => finished((await runHostile("creds", [], [], { harness: provider, auth: { kind: "file", text: login } }, [file])).events, 30_000);

    const codexFile = `${CREDS_ROOT}/codex/auth.json`;
    await fileTurn("codex", codexFile);
    expect(await readBack("codex"), "the agent's own file").toEqual({ status: 0, stdout: login });
    await asRunner(`ln -sf /opt/secret ${codexFile}`);
    expect(await readBack("codex"), "runner may stat the root file but not open it").toEqual({ status: 1, stdout: "" });

    await asRunner(`ln -sf /opt/secret-dir/auth.json ${codexFile}`);
    expect(await readBack("codex"), "a link into a dir runner cannot enter reads as no file").toEqual({ status: LOGIN_FILE_ABSENT, stdout: "" });
  }, 180_000);

  test("an api_key turn after a file turn finds no login file left from the file turn", async () => {
    const file = `${CREDS_ROOT}/codex/auth.json`;
    await finished((await runHostile("creds", [], [], { harness: "codex", auth: { kind: "file", text: JSON.stringify({ key: "k".repeat(40) }) } }, [file])).events, 30_000);
    expect((await asRoot(`test -f ${file} && echo there`)).trim()).toBe("there");
    const keyed = await finished((await runHostile("leak", [], [], { harness: "codex", auth: { kind: "api_key", value: "sk-proj-not-a-real-key-0000" } })).events, 30_000);
    expect(keyed.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "end_turn" } });
    expect(await asRoot(`ls -A ${CREDS_ROOT}/codex`)).toBe("");
  }, 180_000);

  test("a turn's stored key is gone from its root-only input.json before the agent starts, so a later turn's agent can read neither", async () => {
    const key = `sk-ant-api03-${"k".repeat(40)}`;
    const first = await runHostile("idle", ["FACTORY_CANCEL_GRACE_MS=200"], [], { auth: { kind: "api_key", value: key } });
    const end = Date.now() + 30_000;
    while ((await asRoot(`test -s ${first.paths.agentPid} && echo y || true`)).trim() !== "y") {
      if (Date.now() > end) throw new Error("no agent.pid");
      await sleep(100);
    }
    expect((await asRoot(`stat -c '%U %a' ${first.paths.input}`)).trim()).toBe("root 600");
    expect(await asRoot(`cat ${first.paths.input}`)).not.toContain(key);
    await writeStop(first.paths.control);
    await finished(first.events, 30_000);

    const own = turnPaths(ROOT, TurnId.parse(`turn_contained_${n}`)).input;
    const second = await runHostile("peek", [], [], {}, [first.paths.input, own]);
    expect(second.paths.input).toBe(own);
    const all = await finished(second.events, 30_000);
    const seen = all.flatMap((e) => (e.type === "agent.message" ? [e.payload.text] : [])).join("");
    expect(seen).toBe(`${first.paths.input}: EACCES\n${own}: EACCES`);
    await expect(asRunner(`cat ${second.paths.input}`)).rejects.toThrow("Permission denied");
  }, 180_000);

  test("a fork bomb ends the turn, and none of its processes outlive it", async () => {
    const { events } = await runHostile("fork_bomb");
    const all = await finished(events, 60_000);
    expect(all.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "error", error: expect.stringMatching(new RegExp(`^the agent ran \\d+ tasks, near its limit of ${TURN_LIMITS.agentTasks}$`)) } });
    const end = Date.now() + 30_000;
    for (let left = await runnerProcesses(); left > 0; left = await runnerProcesses()) {
      if (Date.now() > end) throw new Error(`${left} runner processes are still alive`);
      await sleep(250);
    }
  }, 300_000);
});
