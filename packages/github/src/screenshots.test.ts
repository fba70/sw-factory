import { PR_BODY_MAX, RepoFullName, SCREENSHOT_LIMITS, type ScreenshotClaim, ScreenshotName, TurnId } from "@factory/core";
import { FakeGitHub, pngWithIdat, ONE_PIXEL_IDAT, pngChunk, rgbaPng } from "@factory/testing";
import { beforeEach, describe, expect, test } from "@factory/testing/test";
import { createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { gitHubApp } from "./app";
import { blobSha } from "./changes";
import { reencodePng } from "./png";
import { inspectScreenshots, screenshotsMarkdown, storeScreenshots } from "./screenshots";
import { prBody } from "./text";

const repo = RepoFullName.parse("ski043/marshal-factory-demo");
const turn = TurnId.parse("dashboard_0f0f.1.1");
const requestedAt = new Date("2026-12-13T10:00:00.123Z");
const SECRET = { name: "MODEL_TOKEN", value: "sk-live-0123456789abcdef" };

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const name = (file: string) => ScreenshotName.parse(file);
const claim = (file: string, caption = `The ${file} page`): ScreenshotClaim => ({ file: name(file), caption });
const reencoded = (png: Uint8Array) => {
  const result = reencodePng(png);
  if (!result.ok) throw new Error(result.reason);
  return result.png;
};
const palettePng = (palette: string) => {
  const entries = Buffer.from(palette.padEnd(Math.ceil(palette.length / 3) * 3, "."));
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const ihdr = pngChunk("IHDR", [...u32(1), ...u32(1), 8, 3, 0, 0, 0]);
  return Buffer.concat([pngWithIdat().subarray(0, 8), ihdr, pngChunk("PLTE", entries), pngChunk("IDAT", deflateSync(Buffer.from([0, 0]))), pngChunk("IEND")]);
};

describe("inspectScreenshots", () => {
  test("a valid shot is kept re-encoded, with its hash and size; text chunks are stripped", () => {
    const withText = pngWithIdat(ONE_PIXEL_IDAT, pngChunk("tEXt", [...Buffer.from("Comment\0hello")]));
    const clean = reencoded(pngWithIdat());
    const { shots, rejected } = inspectScreenshots([claim("home.png")], { accepted: [{ file: "home.png", base64: b64(withText) }], rejected: [] }, []);

    expect(rejected).toEqual([]);
    expect(shots).toEqual([{ file: name("home.png"), caption: "The home.png page", png: clean, sha256: createHash("sha256").update(clean).digest("hex"), bytes: clean.length, width: 1, height: 1 }]);
  });

  test("a secret only in a stripped tEXt chunk is no reason to drop the shot, since it never leaves", () => {
    const leaky = pngWithIdat(ONE_PIXEL_IDAT, pngChunk("tEXt", [...Buffer.from(`Comment\0${SECRET.value}`)]));
    const { shots } = inspectScreenshots([claim("home.png")], { accepted: [{ file: "home.png", base64: b64(leaky) }], rejected: [] }, [SECRET]);
    expect(shots.map((s) => s.file)).toEqual([name("home.png")]);
    expect(Buffer.from(shots[0]!.png).includes(SECRET.value)).toBe(false);
  });

  test("bytes after the image data's zlib stream make the shot corrupt_png, so nothing rides along into the repo", () => {
    const smuggled = pngWithIdat([...ONE_PIXEL_IDAT, ...Buffer.from(SECRET.value)]);
    const { shots, rejected } = inspectScreenshots([claim("home.png")], { accepted: [{ file: "home.png", base64: b64(smuggled) }], rejected: [] }, []);
    expect(shots).toEqual([]);
    expect(rejected).toEqual([{ file: name("home.png"), reason: "corrupt_png" }]);
  });

  test("the secret scan reads the caption and the re-encoded bytes, so it catches literal secrets only: one spelled in the palette or the caption drops the shot", () => {
    const { shots, rejected } = inspectScreenshots(
      [claim("palette.png"), claim("caption.png", `token ${SECRET.value} on screen`), claim("pattern.png")],
      { accepted: [{ file: "palette.png", base64: b64(palettePng(SECRET.value)) }, { file: "caption.png", base64: b64(pngWithIdat()) }, { file: "pattern.png", base64: b64(palettePng("ghs_abcdefghijklmnopqrstuvwxyz0123456789")) }], rejected: [] },
      [SECRET, { name: "GITHUB_TOKEN", pattern: /ghs_[A-Za-z0-9]{36}/g }],
    );
    expect(shots).toEqual([]);
    expect(rejected).toEqual([
      { file: name("palette.png"), reason: "secret" },
      { file: name("caption.png"), reason: "secret" },
      { file: name("pattern.png"), reason: "secret" },
    ]);
  });

  test("every claim ends in exactly one list, in claim order: unclaimed entries are dropped, unanswered claims are missing, sandbox reasons carry over", () => {
    const { shots, rejected } = inspectScreenshots(
      [claim("a.png"), claim("gone.png"), claim("big.png"), claim("bad.png"), claim("text.png")],
      {
        accepted: [
          { file: "a.png", base64: b64(pngWithIdat()) },
          { file: "stray.png", base64: b64(pngWithIdat()) },
          { file: "bad.png", base64: b64(Buffer.concat([pngWithIdat().subarray(0, 20), Buffer.from([1, 2, 3])])) },
          { file: "text.png", base64: b64(Buffer.from("not an image")) },
        ],
        rejected: [{ file: "big.png", reason: "too_large" }],
      },
      [],
    );
    expect(shots.map((s) => s.file)).toEqual([name("a.png")]);
    expect(rejected).toEqual([
      { file: name("gone.png"), reason: "missing" },
      { file: name("big.png"), reason: "too_large" },
      { file: name("bad.png"), reason: "corrupt_png" },
      { file: name("text.png"), reason: "not_png" },
    ]);
  });

  test("the total cap applies again on the trusted side, to the re-encoded bytes: shots past it are over_total", () => {
    const near = rgbaPng(1000, 725, randomBytes(1000 * 725 * 4));
    const files = ["1.png", "2.png", "3.png", "4.png", "5.png"];
    const readout = { accepted: files.map((file) => ({ file, base64: b64(near) })), rejected: [] };

    const { shots, rejected } = inspectScreenshots(files.map((f) => claim(f)), readout, []);

    expect(near.length).toBeLessThan(SCREENSHOT_LIMITS.fileBytes);
    const fit = Math.floor(SCREENSHOT_LIMITS.totalBytes / reencoded(near).length);
    expect(fit).toBeLessThan(files.length);
    expect(shots.map((s) => s.file)).toEqual(files.slice(0, fit).map(name));
    expect(rejected).toEqual(files.slice(fit).map((f) => ({ file: name(f), reason: "over_total" })));
  });

  test("a readout holding a file past the per-file cap is not trusted at all: every claim is unreadable", () => {
    const over = pngWithIdat(new Uint8Array(SCREENSHOT_LIMITS.fileBytes));
    const { shots, rejected } = inspectScreenshots([claim("a.png"), claim("b.png")], { accepted: [{ file: "a.png", base64: b64(over) }, { file: "b.png", base64: b64(pngWithIdat()) }], rejected: [] }, []);
    expect(shots).toEqual([]);
    expect(rejected.map((r) => r.reason)).toEqual(["unreadable", "unreadable"]);
  });

  test("a readout that does not parse rejects every claim as unreadable", () => {
    const { shots, rejected } = inspectScreenshots([claim("a.png"), claim("b.png")], { accepted: [{ file: "../etc/passwd", base64: "" }] }, []);
    expect(shots).toEqual([]);
    expect(rejected).toEqual([
      { file: name("a.png"), reason: "unreadable" },
      { file: name("b.png"), reason: "unreadable" },
    ]);
  });
});

describe("storeScreenshots", () => {
  let github: FakeGitHub;
  let token: string;
  beforeEach(async () => {
    github = new FakeGitHub();
    github.seedRepo(repo, { "README.md": "hello\n" });
    token = (await gitHubApp({ appId: github.appId, privateKey: github.privateKey }, { fetch: github.fetch }).token(repo, "push")).token;
  });

  const after = rgbaPng(2, 1, Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255]));
  const inspected = () => inspectScreenshots([claim("home.png"), claim("after.png")], { accepted: [{ file: "after.png", base64: b64(after) }, { file: "home.png", base64: b64(pngWithIdat()) }], rejected: [] }, []);
  const store = () => storeScreenshots(github.fetch, token, { repo, turn, requestedAt, botLogin: github.bot.name, shots: inspected() });
  const refWrites = () => github.writes().filter((c) => c.path.includes("/git/refs"));
  const evidenceRefs = () => [...github.refs.keys()].filter((key) => key.startsWith(`${repo}#refs/factory/`));

  test("stores the shots as 1.png..n.png in claim order, in a parentless commit by the App's bot dated at the request, under a ref named for the turn and the commit", async () => {
    const stored = await store();

    expect(stored.ref).toBe(`refs/factory/evidence/${turn}/${stored.commit_sha}`);
    expect(github.refs.get(`${repo}#${stored.ref}`)).toBe(stored.commit_sha);
    expect([...github.refs.keys()].filter((k) => k.startsWith(`${repo}#`) && !k.includes("refs/")), "no branch is created").toEqual([`${repo}#main`]);
    const commit = github.commits.get(stored.commit_sha);
    const person = { name: github.bot.name, email: `${github.bot.name}@users.noreply.github.com`, date: "2026-12-13T10:00:00Z" };
    expect(commit).toMatchObject({ parents: [], author: person, committer: person });
    const files = github.trees.get(commit!.tree)!;
    expect([...files.keys()]).toEqual(["1.png", "2.png"]);
    expect(files.get("1.png")?.sha).toBe(blobSha(Buffer.from(reencoded(pngWithIdat()))));
    expect(stored.shots.map((s) => [s.file, s.blob_sha])).toEqual([
      [name("home.png"), blobSha(Buffer.from(reencoded(pngWithIdat())))],
      [name("after.png"), blobSha(Buffer.from(reencoded(after)))],
    ]);
    expect(github.calls.some((c) => c.path.startsWith("/users/")), "the identity costs no lookup").toBe(false);
  });

  test("storing twice with the same inputs gives one commit sha and one ref, confirmed by a read and never moved", async () => {
    const first = await store();
    const second = await store();

    expect(second).toEqual(first);
    expect(evidenceRefs()).toEqual([`${repo}#${first.ref}`]);
    expect(refWrites().every((c) => c.method === "POST"), "a ref is only ever created").toBe(true);
  });

  test("a ref of that name pointing elsewhere is left alone, and the store throws", async () => {
    const commitSha = (await store()).commit_sha;
    const ref = `refs/factory/evidence/${turn}/${commitSha}`;
    const elsewhere = github.pushAsHuman(repo, "scratch", { "x.txt": "x\n" });
    github.refs.set(`${repo}#${ref}`, elsewhere);

    await expect(store()).rejects.toThrow(`points at ${elsewhere}`);
    expect(github.refs.get(`${repo}#${ref}`)).toBe(elsewhere);
  });
});

describe("the screenshots section", () => {
  const commit = "c".repeat(40);
  const hostile = "@octocat fixes #1 ](javascript:alert(1)) <img src=x onerror=alert(1)>\nsecond line";

  test("links each shot by its commit and position, with the caption neutralized and escaped", () => {
    const section = screenshotsMarkdown(repo, commit, [{ caption: "Home page" }, { caption: hostile }]);

    expect(section).toStartWith("### Screenshots\n\n");
    expect(section).toContain(`![Home page](https://github.com/${repo}/blob/${commit}/1.png?raw=true)\n_1. Home page_`);
    expect(section).toContain(`https://github.com/${repo}/blob/${commit}/2.png?raw=true`);
    const caption = section.slice(section.lastIndexOf("_2. "));
    expect(caption).toContain("@\u200boctocat");
    expect(caption).toContain("f\u200bixes \\#1");
    expect(caption).toContain("\\]\\(javascript:alert\\(1\\)\\)");
    expect(caption).toContain("\\<img src=x onerror=alert\\(1\\)\\>");
    expect(caption, "newlines collapse, so a caption cannot start its own block").not.toContain("\n");
    expect(section.match(/\]\(/g), "the only link openers are the factory's own").toHaveLength(2);
  });

  test("goes first, before the agent's note, and a maximal agent text is clipped so the section stays whole within the body limit", () => {
    const section = screenshotsMarkdown(repo, commit, Array.from({ length: SCREENSHOT_LIMITS.count }, () => ({ caption: `${hostile} `.repeat(4).slice(0, 300) })));
    const body = prBody("x".repeat(PR_BODY_MAX), section);

    expect(body.length).toBeLessThanOrEqual(PR_BODY_MAX);
    expect(body).toStartWith(`${section}\n\n> [!NOTE]`);
    expect(body).toEndWith("_End of the agent's text._");
  });

  test.each([
    ["an open code fence", "Done.\n\n```ts\nconst x = 1;"],
    ["an open HTML comment", "Done. <!-- hidden"],
    ["an open details element", "Done.\n<details><summary>more</summary>\n\nstill open"],
  ])("an agent body ending in %s leaves the section intact and ahead of the agent's text", (_, agent) => {
    const section = screenshotsMarkdown(repo, commit, [{ caption: "Home page" }]);
    const body = prBody(agent, section);
    expect(body.indexOf(section)).toBe(0);
    expect(body.indexOf(agent)).toBeGreaterThan(section.length);
  });

  test("captions lose control and direction characters, autolinks are broken, and a blank caption falls back to its number", () => {
    const section = screenshotsMarkdown(repo, commit, [{ caption: "evil\u202ecod.exe\u0007 at https://evil.example and www.evil.example" }, { caption: " \u200e\u2066 " }]);
    expect(section).toContain("_1. evilcod.exe at https://\u200bevil.example and www.\u200bevil.example_");
    expect(section).not.toMatch(/[\u0007\u202e\u200e\u2066]/);
    expect(section).toContain(`![Screenshot 2](https://github.com/${repo}/blob/${commit}/2.png?raw=true)\n_2. Screenshot 2_`);
  });

  test("no shots, no section, and the body is what it was", () => {
    expect(screenshotsMarkdown(repo, commit, [])).toBe("");
    expect(prBody("text", "")).toBe(prBody("text"));
  });
});
