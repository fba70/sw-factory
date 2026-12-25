import { expect, test } from "@factory/testing/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./base.sh", import.meta.url));
const script = readFileSync(SCRIPT, "utf8");
const dockerfile = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");
const instructions = dockerfile.replace(/^#.*\n/gm, "").replace(/\\\n\s*/g, "").split("\n").filter(Boolean);
const workflow = readFileSync(new URL("../../../.github/workflows/agent-image.yml", import.meta.url), "utf8");
const pin = (name: string) => new RegExp(`^${name}=(\\S+)$`, "m").exec(script)?.[1];
const lock = JSON.parse(/<<'LOCK'\n([\s\S]*?)\nLOCK\n/.exec(script)?.[1] ?? "null") as {
  lockfileVersion: number;
  packages: Record<string, { version?: string; resolved?: string; integrity?: string; dependencies?: Record<string, string> }>;
};
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const runFunction = (fn: string, ...args: string[]) => spawnSync("bash", ["-c", `source "$1"; shift; ${fn} "$@"`, "base-test", SCRIPT, ...args], { encoding: "utf8" });

test("the embedded lockfile pins exactly base.sh's versions, so a bump without a new lock fails here instead of in npm ci", () => {
  expect(lock.lockfileVersion).toBe(3);
  expect(
    lock.packages[""]?.dependencies,
    "regenerate the LOCK heredoc: write_manifest's package.json into an empty dir named lock2, seeded with the current lock, `npm install --package-lock-only --ignore-scripts` in a linux/amd64 node container, paste package-lock.json",
  ).toEqual({
    "@agentclientprotocol/claude-agent-acp": pin("CLAUDE_AGENT_ACP_VERSION")!,
    "@agentclientprotocol/codex-acp": pin("CODEX_ACP_VERSION")!,
    "@agentclientprotocol/sdk": pin("ACP_SDK_VERSION")!,
    "agent-browser": pin("AGENT_BROWSER_VERSION")!,
    bun: pin("BUN_VERSION")!,
  });
  expect(lock.packages["node_modules/@agentclientprotocol/claude-agent-acp"]?.version).toBe(pin("CLAUDE_AGENT_ACP_VERSION")!);
  expect(lock.packages["node_modules/@agentclientprotocol/sdk"]?.version).toBe(pin("ACP_SDK_VERSION")!);
  expect(lock.packages["node_modules/bun"]?.version).toBe(pin("BUN_VERSION")!);
});

test("the lock pins codex-acp and agent-browser at the script's versions", () => {
  expect(lock.packages["node_modules/@agentclientprotocol/codex-acp"]?.version).toBe(pin("CODEX_ACP_VERSION")!);
  expect(lock.packages["node_modules/agent-browser"]?.version).toBe(pin("AGENT_BROWSER_VERSION")!);
  expect(lock.packages["node_modules/@agent-browser/cli-linux-x64-gnu"]?.version).toBe(pin("AGENT_BROWSER_VERSION")!);
});

test("every locked package comes from the npm registry with an integrity hash", () => {
  const unpinned = Object.entries(lock.packages).filter(([path, p]) => path !== "" && !(p.resolved?.startsWith("https://registry.npmjs.org/") && p.integrity?.startsWith("sha512-")));
  expect(unpinned.map(([path]) => path)).toEqual([]);
});

test("the one download outside the lockfile is the Chrome for Testing zip, pinned by version and sha256", () => {
  expect([...script.matchAll(/^\s*curl .*$/gm)].map(([line]) => line.trim())).toEqual(['curl -fsSL --proto =https -o "$zip" "$CHROME_HEADLESS_SHELL_URL"']);
  expect(pin("CHROME_HEADLESS_SHELL_URL")).toBe("https://storage.googleapis.com/chrome-for-testing-public/$CHROME_HEADLESS_SHELL_VERSION/linux64/chrome-headless-shell-linux64.zip");
  expect(pin("CHROME_HEADLESS_SHELL_SHA256")).toMatch(/^[0-9a-f]{64}$/);
});

test("the Chrome for Testing zip is checked by sha256 before it is unpacked", () => {
  const dir = mkdtempSync(join(tmpdir(), "base-sh-"));
  const zip = join(dir, "chrome-headless-shell-linux64.zip");
  mkdirSync(join(dir, "chrome-headless-shell-linux64"));
  writeFileSync(join(dir, "chrome-headless-shell-linux64", "chrome-headless-shell"), "#!/bin/sh\n");
  expect(spawnSync("zip", ["-qr", zip, "chrome-headless-shell-linux64"], { cwd: dir }).status).toBe(0);
  const wrong = "0".repeat(64);

  const bad = runFunction("unpack_chrome", zip, wrong, join(dir, "bad", "159"));
  expect(bad.status).not.toBe(0);
  expect(bad.stderr).toContain(`want ${wrong}`);
  expect(existsSync(join(dir, "bad"))).toBe(false);

  expect(runFunction("unpack_chrome", zip, sha256(readFileSync(zip)), join(dir, "good", "159")).status).toBe(0);
  expect(readFileSync(join(dir, "good", "159", "chrome-headless-shell"), "utf8")).toBe("#!/bin/sh\n");
});

test("pstack comes from GitHub by its pinned commit, so the pin names the content", () => {
  expect(pin("PSTACK_SHA")).toMatch(/^[0-9a-f]{40}$/);
  expect(pin("PSTACK_REPO")).toBe("https://github.com/michael-denyer/pstack-claude.git");
  expect(script).toContain('git -C "$staging" fetch -q --depth 1 "$PSTACK_REPO" "$PSTACK_SHA"');
});


test("only the Claude and Codex agents are installed", () => {
  expect(script.replace(/<<'LOCK'\n[\s\S]*?\nLOCK\n/, "")).not.toMatch(/grok|cursor-agent|CURSOR_|\.cursor/i);
  expect(Object.keys(lock.packages).filter((path) => /xai|grok|cursor/i.test(path))).toEqual([]);
});

test("base.sh has install, verify and verify-live, and refuses anything else", () => {
  const usage = spawnSync("bash", [SCRIPT, "nope"], { encoding: "utf8" });
  expect(usage.status).not.toBe(0);
  expect(usage.stderr).toContain("usage: base.sh install|verify|verify-live");
});

test("only the container build turns Chrome's sandbox off", () => {
  const body = (name: string) => new RegExp(`^${name}\\(\\) \\{\\n([\\s\\S]*?)^\\}`, "m").exec(script)?.[1] ?? "";
  expect(body("verify")).toContain('verify_browser "$probe_home" AGENT_BROWSER_ARGS=--no-sandbox');
  expect(body("verify_live")).toContain('verify_browser "$probe_home"\n');
  for (const check of ["verify_sdk_user", "verify_containment", "verify_limits"]) {
    expect(body("verify")).toContain(check);
    expect(body("verify_live")).toContain(check);
  }
});

test("the image starts from a Node 24 base pinned by version and digest", () => {
  expect(instructions[0]).toMatch(/^FROM node:24\.\d+\.\d+-bookworm@sha256:[0-9a-f]{64}$/);
  expect(instructions.filter((line) => line.startsWith("FROM "))).toHaveLength(1);
});

test("the image runs as ubuntu, uid 1000, in an upload dir that only ubuntu can read", () => {
  expect(instructions.slice(-2)).toEqual(["USER ubuntu", "WORKDIR /vercel/sandbox"]);
  expect(dockerfile).toContain("userdel --remove node");
  expect(dockerfile).toContain("useradd --uid 1000 --user-group --create-home --shell /bin/bash ubuntu");
  expect(dockerfile).toContain("chmod 0700 /home/ubuntu");
  expect(dockerfile).toContain("install -d -o ubuntu -g ubuntu -m 0700 /vercel/sandbox");
  expect([pin("SDK_USER"), pin("SDK_DIR")]).toEqual(["ubuntu", "/vercel/sandbox"]);
});

test("ubuntu alone gets passwordless sudo, and runner gets none", () => {
  expect(dockerfile.match(/NOPASSWD/g)).toHaveLength(1);
  expect(dockerfile).toContain("echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/ubuntu");
  expect(dockerfile).toContain("visudo -cf /etc/sudoers.d/ubuntu");
  expect(dockerfile + script).not.toMatch(/runner ALL|usermod|adduser .*sudo|--groups/);
  expect(script).toContain('if as_runner sudo -n true >/dev/null 2>&1; then fail "$RUNNER can sudo"; fi');
});

test("the build installs, then verifies, so a broken image never ships", () => {
  const install = instructions.findIndex((line) => line.startsWith("RUN bash /opt/factory/base.sh install "));
  const verify = instructions.indexOf("RUN bash /opt/factory/base.sh verify");
  expect(instructions).toContain("COPY base.sh /opt/factory/base.sh");
  expect(install).toBeGreaterThan(0);
  expect(verify).toBeGreaterThan(install);
});

test("the workflow pushes an amd64 image under a tag of the commit and the image's inputs, with actions pinned by commit", () => {
  expect(workflow).toContain("platforms: linux/amd64");
  expect(workflow).toContain("provenance: false");
  expect(workflow).toContain("id-token: write");
  expect(workflow).toContain('ref="$VCR_REPOSITORY:${GITHUB_SHA::7}-$hash"');
  expect(workflow).toContain("FACTORY_SANDBOX_IMAGE=$REF");
  const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(([, action]) => action!);
  expect(uses.filter((action) => !/@[0-9a-f]{40}$/.test(action))).toEqual([]);
});
