import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import skill from "./skills/factory/SKILL.md" with { type: "text" };
import { factoryPluginDir } from "./harness";

const MANIFEST = `${JSON.stringify({ name: "factory", version: "0.0.0", description: "The software factory's standing rules for its coding agents." })}\n`;

export const factorySkillPath = (root: string) => `${factoryPluginDir(root)}/skills/factory/SKILL.md`;

/** The skill ships in the driver bundle, so every turn finds it at the preamble's path whatever snapshot its sandbox came from. */
export function installFactorySkill(root: string): void {
  writeIfChanged(`${factoryPluginDir(root)}/.claude-plugin/plugin.json`, MANIFEST);
  writeIfChanged(factorySkillPath(root), skill);
}

function writeIfChanged(path: string, text: string): void {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
  const draft = `${path}.${process.pid}`;
  writeFileSync(draft, text, { mode: 0o644 });
  renameSync(draft, path);
}
