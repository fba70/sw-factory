import { expect, test } from "@factory/testing/test";
import { blockText, NOT_FOUND_MARK, WORDMARK } from "./art";
import { sweepFrame } from "./frames";

const widths = (art: string) => new Set(art.split("\n").filter(Boolean).map((line) => [...line].length));

test("block text draws two pixel rows per line with half blocks", () => {
  expect(blockText("l")).toBe("█   \n█   \n▀▀▀▀");
});

test("every line of a word has the same width, so the art stays on its grid", () => {
  for (const word of ["marshal", "factory", "404"]) expect(widths(blockText(word)).size).toBe(1);
  expect(WORDMARK).toBe(`${blockText("marshal")}\n\n${blockText("factory")}`);
  expect(NOT_FOUND_MARK).toBe(blockText("404"));
});

test("block text refuses a character it has no glyph for", () => {
  expect(() => blockText("marshal?")).toThrow('no glyph for "?"');
});

test("the sweep keeps its width and its glow at every frame", () => {
  for (let frame = 0; frame < 40; frame++) {
    const bar = sweepFrame(frame, 14);
    expect(bar.length).toBe(14);
    expect(bar).toContain("░▒▓▓▒░");
  }
});
