import { expect, test } from "@factory/testing/test";
import { setTimeout as sleep } from "node:timers/promises";
import { LENS } from "../../scripts/build";
import { command, describeLive, liveMachine, uploadDriver } from "../testing/live-machine";
import type { InspectLimits } from "./lens";

const DIST = "/srv/lens";
const PLANTER_FILE = "/opt/planter.mjs";
const LIMITS: InspectLimits = { files: 200, diffBytes: 512 * 1_024, fileDiffBytes: 64 * 1_024, fileBytes: 256 * 1_024, treeEntries: 5_000 };
const ORIGINAL = "ROOT ONLY ORIGINAL";

let base = "";
let attackBase = "";

const PLANTER = `import { readdirSync, renameSync, symlinkSync } from "node:fs";
const [mode, ms] = process.argv.slice(2);
const end = Date.now() + Number(ms);
const links = { patch: [["patch", "/root-victim.txt"]], index: [["index", "/root-victim.txt"]], dir: [["into-victim-dir", "/root-victim-dir"]], objects: [] }[mode];
let planted = 0;
while (Date.now() < end) {
  let scratches = [];
  try {
    scratches = readdirSync("/tmp").filter((name) => name.startsWith("factory-lens-"));
  } catch {}
  for (const scratch of scratches) {
    let subs = ["work", "index.d", "objects", "refs"];
    try {
      subs = [...new Set([...subs, ...readdirSync("/tmp/" + scratch)])];
    } catch {}
    for (const sub of subs) {
      const at = "/tmp/" + scratch + "/" + sub;
      for (const [name, target] of links) {
        try {
          symlinkSync(target, at + "/" + name);
          planted++;
        } catch {}
      }
      if (mode !== "objects") continue;
      try {
        renameSync(at + "/objects", at + "/objects.real");
        symlinkSync("/root-victim-dir", at + "/objects");
        planted++;
      } catch {}
    }
  }
}
console.log(planted);
`;

const request = (verb: object, workspace = "/workspace", at = base) => JSON.stringify({ workspace, base: at, limits: LIMITS, ...verb });
const inspectLoop = async (requests: string[]) =>
  (await root(`for req in ${command(...requests)}; do node --input-type=module - "$req" < ${DIST}/${LENS.name} 2>/dev/null || echo '{"ok":false}'; done`))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { ok: boolean; value?: { files?: { path: string; notices: { reason: string }[] }[] } });

const fingerprint = () => root("cd /workspace/.git && find . -printf '%p %m %s %T@ %C@ %i %u\\n' | sort | sha256sum");
const resetVictims = () =>
  root(
    `printf '${ORIGINAL}' > /root-victim.txt && chmod 600 /root-victim.txt && rm -rf /root-victim-dir && install -d -m 0700 /root-victim-dir && touch /root-victim-dir/keep && chown -R root:root /root-victim-dir`,
  );
const victims = () => root("stat -c '%u %a %s' /root-victim.txt /root-victim-dir /root-victim-dir/keep && cat /root-victim.txt");

const machine = liveMachine("lens", async (machine) => {
  await uploadDriver(machine, DIST);
  await machine.write(PLANTER_FILE, PLANTER);
  await machine.root("install -d -o runner -g runner /attack");
  await machine.runner(
    "git init -q && printf 'one\\n' > a.txt && printf 'locked\\n' > locked.txt && git add -A && git -c user.email=t@example.com -c user.name=t commit -qm base && printf 'two\\n' > a.txt && printf 'changed\\n' > locked.txt && chmod 000 locked.txt && printf 'fresh\\n' > new.txt",
    "/workspace",
  );
  base = (await machine.runner("git rev-parse HEAD", "/workspace")).trim();
  await machine.runner("git init -q && printf 'one\\n' > a.txt && git add -A && git -c user.email=t@example.com -c user.name=t commit -qm base && printf 'two\\n' > a.txt", "/attack");
  attackBase = (await machine.runner("git rev-parse HEAD", "/attack")).trim();
});
const root = (script: string) => machine().root(script);
const runner = (script: string) => machine().runner(script);

describeLive("the inspector as root with git as the agent uid, in a real sandbox", () => {
  test("reads as the agent uid, leaves the agent's .git and /tmp as they were", async () => {
    const before = await fingerprint();
    const tmp = await root("ls -A /tmp");
    const [diff, tree, file] = await inspectLoop([request({ verb: "diff" }), request({ verb: "tree", rev: "work" }), request({ verb: "file", rev: "work", path: "new.txt" })]);
    expect(diff?.value?.files?.map((entry) => [entry.path, entry.notices.map((notice) => notice.reason)])).toEqual([
      ["a.txt", []],
      ["locked.txt", ["unreadable"]],
      ["new.txt", []],
    ]);
    expect(tree?.ok).toBe(true);
    expect(file).toMatchObject({ ok: true, value: { text: "fresh\n" } });
    expect(await fingerprint()).toBe(before);
    expect(await root("ls -A /tmp")).toBe(tmp);
    expect(tmp).not.toContain("factory-lens-");
  }, 60_000);

  test.each(["patch", "objects", "index", "dir"])(
    "an agent planting %p links into the inspector's scratch dirs cannot make root write, chown or delete through them",
    async (mode) => {
      await resetVictims();
      const before = await victims();
      const planter = runner(command("node", PLANTER_FILE, mode, "5000"));
      planter.catch(() => {});
      await sleep(1_000);
      const replies = await inspectLoop(Array.from({ length: 20 }, () => request({ verb: "diff" }, "/attack", attackBase)));
      const planted = await planter;
      expect(replies.length).toBe(20);
      expect(planted.trim(), "the planter ran to its end and counted its links").toMatch(/^\d+$/);
      expect(await victims()).toBe(before);
      expect(before).toContain(ORIGINAL);
    },
    120_000,
  );
});
