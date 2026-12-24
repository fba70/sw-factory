import { MESSAGE_TEXT_MAX } from "@factory/core";
import { describe, expect, test } from "@factory/testing/test";
import { composeReview, type Draft, unsent } from "./message";

const draft = (n: number, body: string, side: "old" | "new" = "new"): Draft => ({ id: `d${n}`, anchor: { path: "src/app.ts", side, line: n }, code: `  line ${n};  `, body });

describe("composeReview", () => {
  test("the summary, then each comment as path:line, the quoted line and the comment", () => {
    const { text, left, summaryCut } = composeReview("  Tighten the retry.  ", [draft(12, " Use a constant. "), draft(3, "Why was this removed?", "old")]);
    expect(text).toBe(
      [
        "Tighten the retry.",
        "Comments on the diff:",
        "src/app.ts:12\n> line 12;\nUse a constant.",
        "src/app.ts:3 (removed line)\n> line 3;\nWhy was this removed?",
      ].join("\n\n"),
    );
    expect(left).toBe(0);
    expect(summaryCut).toBe(false);
  });

  test("with no summary the message starts at the comments, and with nothing at all it is empty", () => {
    expect(composeReview("   ", [draft(1, "Fix")]).text).toBe("Comments on the diff:\n\nsrc/app.ts:1\n> line 1;\nFix");
    expect(composeReview("Only a summary", []).text).toBe("Only a summary");
    expect(composeReview("  ", []).text).toBe("");
    expect(composeReview("", [draft(1, "   ")]).text, "a blank comment adds nothing").toBe("");
  });

  test("over the limit, whole comments drop from the end and the message says how many", () => {
    const drafts = Array.from({ length: 40 }, (_, i) => draft(i + 1, "x".repeat(150)));
    const { text, left } = composeReview("Summary", drafts);
    expect(text.length).toBeLessThanOrEqual(MESSAGE_TEXT_MAX);
    expect(left).toBeGreaterThan(0);
    expect(text.endsWith(`[${left} more comments left out to stay under ${MESSAGE_TEXT_MAX} characters]`)).toBe(true);
    const kept = drafts.length - left;
    expect(text).toContain(`src/app.ts:${kept}\n`);
    expect(text).not.toContain(`src/app.ts:${kept + 1}\n`);
  });

  test("a summary longer than the limit is cut with an ellipsis and still fits", () => {
    const { text, summaryCut, left } = composeReview("s".repeat(5_000), []);
    expect(text.length).toBe(MESSAGE_TEXT_MAX);
    expect(text.endsWith("…")).toBe(true);
    expect(summaryCut).toBe(true);
    expect(left).toBe(0);
  });

  test("a message exactly at the limit is sent whole", () => {
    const summary = "y".repeat(MESSAGE_TEXT_MAX);
    expect(composeReview(summary, [])).toEqual({ text: summary, sent: [], left: 0, summaryCut: false });
  });

  test("a cut never splits an emoji, so the message holds no lone surrogate", () => {
    const summary = `${"s".repeat(MESSAGE_TEXT_MAX - 2)}😀😀`;
    const { text } = composeReview(summary, []);
    expect(text).toBe(`${"s".repeat(MESSAGE_TEXT_MAX - 2)}…`);
  });

  test("sent holds the comments the message carries, as it carries them: not blank ones, not ones left out", () => {
    expect(composeReview("", [draft(1, "Fix"), draft(2, "  "), draft(3, "And this")]).sent).toEqual([
      { id: "d1", body: "Fix" },
      { id: "d3", body: "And this" },
    ]);
    const drafts = Array.from({ length: 40 }, (_, i) => draft(i + 1, "x".repeat(150)));
    const { sent, left } = composeReview("Summary", drafts);
    expect(sent.map((s) => s.id)).toEqual(drafts.slice(0, drafts.length - left).map((d) => d.id));
  });
});

describe("unsent", () => {
  test("a send clears the drafts it carried, and keeps one added or edited while it was pending, with its new text", () => {
    const { sent } = composeReview("", [draft(1, "Fix"), draft(2, "Rename")]);
    const now = [draft(1, "Fix"), draft(2, "Rename, and add a test"), draft(3, "Added while sending")];
    expect(unsent(now, sent)).toEqual([draft(2, "Rename, and add a test"), draft(3, "Added while sending")]);
  });
});
