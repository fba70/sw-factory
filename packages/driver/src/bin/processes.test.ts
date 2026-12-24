import { afterAll, expect, test } from "@factory/testing/test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { alive } from "./fixtures/root";
import { type Kill, killUidProcesses, stopAgent } from "./processes";

const dir = mkdtempSync(`${tmpdir()}/processes-`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a stop whose agent group is already gone at SIGKILL still kills the tool in its own process group", async () => {
  const toolPidFile = `${dir}/tool.pid`;
  const agent = spawn("bash", ["-c", `trap '' TERM HUP; set -m; sleep 300 & echo $! > '${toolPidFile}'; set +m; exec sleep 300`], { detached: true, stdio: "ignore" });
  const pgid = agent.pid as number;
  while (!existsSync(toolPidFile) || readFileSync(toolPidFile, "utf8") === "") await sleep(20);
  const tool = Number(readFileSync(toolPidFile, "utf8"));
  expect(alive(tool)).toBe(true);

  const vanishesBeforeKill: Kill = (pid, signal) => {
    process.kill(pid, signal);
    if (pid === -pgid && signal === "SIGKILL") throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
  };
  expect(await stopAgent({ pgid, uid: null }, 200, vanishesBeforeKill)).toEqual({ group: "terminated", strays: 1 });
  expect(alive(tool)).toBe(false);
});

test("#57: killUidProcesses stops and kills every process of the uid but itself, a process whose command marker was stripped included", async () => {
  const escaped = spawn("env", ["-i", "sleep", "300"], { detached: true, stdio: "ignore" });
  const uid = process.getuid?.() ?? -1;
  const signalled: { pid: number; signal: NodeJS.Signals | 0 }[] = [];
  const recordOnly: Kill = (pid, signal) => void signalled.push({ pid, signal });
  try {
    await sleep(100);
    expect(killUidProcesses(uid, recordOnly)).toBeGreaterThan(0);
    const stopped = signalled.filter((s) => s.signal === "SIGSTOP").map((s) => s.pid);
    expect(stopped).toContain(escaped.pid as number);
    expect(stopped).not.toContain(process.pid);
    expect(signalled.filter((s) => s.signal === "SIGKILL").map((s) => s.pid).sort()).toEqual([...stopped].sort());
  } finally {
    escaped.kill("SIGKILL");
  }
});
