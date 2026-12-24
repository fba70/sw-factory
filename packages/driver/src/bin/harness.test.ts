import { describe, expect, test } from "@factory/testing/test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { factoryPluginDir, PSTACK_SKILLS, pstackPluginDir, SESSION_META } from "./harness";

const BASE_SH = fileURLToPath(new URL("../../../sandbox/provision/base.sh", import.meta.url));
const fromBaseSh = (expression: string) => spawnSync("bash", ["-c", `source "$1"; printf '%s\\n' ${expression}`, "harness-test", BASE_SH], { encoding: "utf8" }).stdout.trim().split("\n");

test("Claude's skill filter names exactly the skills base.sh links for the other harnesses, from the plugins base.sh installs", () => {
  expect<readonly string[]>(PSTACK_SKILLS).toEqual(fromBaseSh('"${PSTACK_SKILLS[@]}"'));
  const [root] = fromBaseSh('"$FACTORY_DIR"');
  expect([pstackPluginDir(root!), factoryPluginDir(root!)]).toEqual(fromBaseSh('"$PSTACK_PLUGIN" "$FACTORY_PLUGIN"'));
});

describe("Claude's session meta", () => {
  const options = (meta: unknown) => (meta as { claudeCode: { options: { plugins: { path: string }[]; skills: string[]; disallowedTools: string[] } } }).claudeCode.options;

  test("with pstack installed it loads both plugins, filters the listing to factory and the 38 shipped pstack skills, and disallows Workflow", () => {
    const meta = options(SESSION_META.claude("/opt/factory", () => true));
    expect(meta.plugins).toEqual([
      { type: "local", path: "/opt/factory/skills" },
      { type: "local", path: "/opt/factory/pstack/plugins/pstack" },
    ] as never);
    expect(meta.skills).toHaveLength(39);
    expect(meta.skills).toContain("factory:factory");
    expect(meta.skills).toContain("pstack:poteto-mode");
    expect(meta.disallowedTools).toEqual(["Workflow"]);
  });

  test("a sandbox from a snapshot without pstack gets the factory plugin alone, never a plugin path it lacks", () => {
    const asked: string[] = [];
    const meta = options(SESSION_META.claude("/opt/factory", (path) => (asked.push(path), false)));
    expect(asked).toEqual(["/opt/factory/pstack/plugins/pstack"]);
    expect(meta.plugins).toEqual([{ type: "local", path: "/opt/factory/skills" }] as never);
    expect(meta.skills).toEqual(["factory:factory"]);
    expect(meta.disallowedTools).toEqual(["Workflow"]);
  });
});
