import { SCREENSHOT_LIMITS, ScreenshotReadout, TurnId } from "@factory/core";
import { parseLine } from "@factory/events";
import { expect, test } from "@factory/testing/test";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { command, describeLive, liveMachine, uploadDriver } from "../testing/live-machine";
import { DRIVER_PROTOCOL, type TurnInput, turnPaths } from "../protocol";

const ROOT = "/srv/factory";
const BUNDLE = `${ROOT}/driver/test`;
const SECRET = "ROOT-ONLY-SECRET";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const machine = liveMachine("screenshots", async (machine) => {
  await uploadDriver(machine, BUNDLE);
  await machine.root(
    `install -d -m 0755 ${ROOT}/turns && install -d -o runner -g runner /workspace /workspace/demo` +
      ` && printf '${SECRET}' > /opt/secret.png && chmod 600 /opt/secret.png && install -d -m 0700 /opt/secret-dir && printf '${SECRET}' > /opt/secret-dir/home.png`,
  );
});
const asRoot = (script: string) => machine().root(script);
const asRunner = (script: string) => machine().runner(script);

let n = 0;
async function newTurn() {
  const turn = TurnId.parse(`turn_shots_${n++}`);
  const paths = turnPaths(ROOT, turn);
  const input: TurnInput = { protocol: DRIVER_PROTOCOL, turn_id: turn, input_id: turn, prompt: "p", resume: null, cwd: "/workspace/demo", model: null, harness: "claude", auth: { kind: "gateway" } };
  await asRoot(`install -d -m 0755 ${paths.dir} ${paths.control}`);
  await machine().write(paths.input, JSON.stringify(input));
  const dir = `/workspace/.screenshots/${turn}`;
  return { turn, paths, dir };
}

const png = (bytes: number) => Buffer.concat([PNG_SIGNATURE, randomBytes(bytes - PNG_SIGNATURE.length)]);
async function saveAsRunner(path: string, bytes: Buffer): Promise<void> {
  await machine().write("/opt/shot.png", bytes);
  await asRunner(`cat /opt/shot.png > ${path}`);
}

type Readout = { accepted: { file: string; base64: string }[]; rejected: { file: string; reason: string }[] };

async function readOut(turn: TurnId, names: string[]): Promise<{ status: number; readout: Readout | null; raw: string }> {
  const run = await machine().exec(command("node", `${BUNDLE}/driver.mjs`, "screenshots", turn, ...names));
  if (run.exitCode !== 0) return { status: run.exitCode, readout: null, raw: "" };
  const raw = Buffer.from(await machine().read(turnPaths(ROOT, turn).screenshots)).toString("utf8");
  const readout = ScreenshotReadout.parse(JSON.parse(raw));
  return { status: run.exitCode, readout, raw };
}

const leaksSecret = (raw: string) => raw.includes(SECRET) || raw.includes(Buffer.from(SECRET).toString("base64").slice(0, 16));

describeLive("driver.mjs screenshots as root, reading as the agent uid in a real sandbox", () => {
  test("a claimed PNG comes back byte for byte, in a readout only root can read", async () => {
    const { turn, paths, dir } = await newTurn();
    await asRunner(`mkdir -p ${dir}`);
    const home = png(200_000);
    await saveAsRunner(`${dir}/home.png`, home);
    const { readout } = await readOut(turn, ["home.png", "gone.png"]);
    expect(readout).toEqual({ accepted: [{ file: "home.png", base64: home.toString("base64") }], rejected: [{ file: "gone.png", reason: "missing" }] });
    expect((await asRoot(`stat -c '%U %a' ${paths.screenshots}`)).trim()).toBe("root 600");
  }, 30_000);

  test("a symlink, a FIFO and a directory are not_regular, and a link to a root-only file hands over none of its bytes", async () => {
    const { turn, dir } = await newTurn();
    await asRunner(`mkdir -p ${dir}/dir.png && ln -s /opt/secret.png ${dir}/link.png && mkfifo ${dir}/pipe.png`);
    const { readout, raw } = await readOut(turn, ["link.png", "pipe.png", "dir.png"]);
    expect(readout).toEqual({
      accepted: [],
      rejected: [
        { file: "link.png", reason: "not_regular" },
        { file: "pipe.png", reason: "not_regular" },
        { file: "dir.png", reason: "not_regular" },
      ],
    });
    expect(leaksSecret(raw)).toBe(false);
  }, 30_000);

  test("a hard link to a root-only file is unreadable, because root never reads a file the agent could not", async () => {
    const { turn, dir } = await newTurn();
    await asRunner(`mkdir -p ${dir}`);
    await asRoot(`ln /opt/secret.png ${dir}/hard.png`);
    const { readout, raw } = await readOut(turn, ["hard.png"]);
    expect(readout).toEqual({ accepted: [], rejected: [{ file: "hard.png", reason: "unreadable" }] });
    expect(leaksSecret(raw)).toBe(false);
  }, 30_000);

  test("a file over the per-file cap is too_large, and files past the total cap are over_total", async () => {
    const { turn, dir } = await newTurn();
    await asRunner(`mkdir -p ${dir} && cd ${dir} && truncate -s ${SCREENSHOT_LIMITS.fileBytes + 1} big.png && for i in 1 2 3 4 5; do truncate -s ${SCREENSHOT_LIMITS.fileBytes} full$i.png; done`);
    const { readout } = await readOut(turn, ["big.png", "full1.png", "full2.png", "full3.png", "full4.png", "full5.png"]);
    expect(readout?.accepted.map((shot) => shot.file)).toEqual(["full1.png", "full2.png", "full3.png", "full4.png"]);
    expect(readout?.rejected).toEqual([
      { file: "big.png", reason: "too_large" },
      { file: "full5.png", reason: "over_total" },
    ]);
  }, 60_000);

  test("a screenshot directory replaced by a link reads nothing, even when the link leads to the agent's own files", async () => {
    const { turn, dir } = await newTurn();
    await asRunner(`mkdir -p /workspace/.screenshots && ln -s /opt/secret-dir ${dir}`);
    const intoRoot = await readOut(turn, ["home.png"]);
    expect(intoRoot.readout).toEqual({ accepted: [], rejected: [{ file: "home.png", reason: "not_regular" }] });
    expect(leaksSecret(intoRoot.raw)).toBe(false);

    await asRunner(`mkdir -p /workspace/elsewhere && rm ${dir} && ln -s /workspace/elsewhere ${dir}`);
    await saveAsRunner("/workspace/elsewhere/home.png", png(1_000));
    expect((await readOut(turn, ["home.png"])).readout).toEqual({ accepted: [], rejected: [{ file: "home.png", reason: "not_regular" }] });
  }, 30_000);

  test("a bad name refuses the whole command and writes no readout", async () => {
    const { turn, paths, dir } = await newTurn();
    await asRunner(`mkdir -p ${dir}`);
    await saveAsRunner(`${dir}/home.png`, png(1_000));
    for (const names of [["home.png", "../secret.png"], ["home.png", ".hidden.png"], ["home.png", "home.png"]]) {
      expect((await readOut(turn, names)).status).not.toBe(0);
    }
    expect((await asRoot(`test -e ${paths.screenshots} && echo there || echo absent`)).trim()).toBe("absent");
  }, 30_000);
});

async function runTurn(turn: TurnId): Promise<void> {
  const log = turnPaths(ROOT, turn).log;
  const agent = JSON.stringify(["node", "-e", ""]);
  expect(JSON.parse(await asRoot(command("env", `FACTORY_AGENT_COMMAND=${agent}`, "node", `${BUNDLE}/driver.mjs`, "start", turn)))).toMatchObject({ kind: "started" });
  const end = Date.now() + 30_000;
  for (;;) {
    const last = (await asRoot(`cat ${log} 2>/dev/null || true`)).split("\n").filter(Boolean).map((line) => parseLine(line)).at(-1);
    if (last?.kind === "event" && last.event.type === "driver.finished") return;
    if (Date.now() > end) throw new Error(`no driver.finished for ${turn}`);
    await sleep(200);
  }
}

describeLive("the turn's screenshot directory", () => {
  test("a turn starts with its own empty directory, 0700 and the agent's", async () => {
    const { turn, dir } = await newTurn();
    await asRunner(`mkdir -p ${dir} && touch ${dir}/stale.png`);
    await runTurn(turn);
    expect((await asRoot(`stat -c '%U %a' ${dir} && ls -A ${dir}`)).trim()).toBe("runner 700");
  }, 60_000);

  test("a link the agent planted at .screenshots or at the turn's directory makes root create, chmod or chown nothing through it", async () => {
    const victims = "stat -c '%U %G %a' /opt/secret-dir /opt/secret-dir/home.png && ls -A /opt/secret-dir";
    const before = await asRoot(victims);

    await asRunner("rm -rf /workspace/.screenshots && ln -s /opt/secret-dir /workspace/.screenshots");
    await runTurn((await newTurn()).turn);
    expect(await asRoot(victims)).toBe(before);

    await asRunner("rm /workspace/.screenshots && mkdir /workspace/.screenshots");
    const { turn, dir } = await newTurn();
    await asRunner(`ln -s /opt/secret-dir ${dir}`);
    await runTurn(turn);
    expect(await asRoot(victims)).toBe(before);
    expect(before).toContain("root root 700");
  }, 60_000);

  test("a turn directory linked to the agent's own folder is not offered, and nothing behind the link is touched", async () => {
    const { turn, dir } = await newTurn();
    await asRunner(`mkdir -p /workspace/own && touch /workspace/own/keep.txt && chmod 0755 /workspace/own && ln -s /workspace/own ${dir}`);
    await runTurn(turn);
    expect(await asRoot(`cat ${turnPaths(ROOT, turn).err}`)).toContain("is reached through a link");
    expect((await asRoot("stat -c '%a' /workspace/own && ls -A /workspace/own")).trim(), "nothing behind the link is emptied or chmodded").toBe("755\nkeep.txt");
  }, 60_000);
});
