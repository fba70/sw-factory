import type { DiffFile } from "@factory/driver/lens";
import { describe, expect, test } from "@factory/testing/test";
import { anchorKey, buildTree, changedRange, type Line, lineCodes, numberLines, partners, splitRows } from "./lines";

const hunk = (header: string, lines: [Line["kind"], string][]) => ({ header, lines: lines.map(([kind, text]) => ({ kind, text })) });

describe("numberLines", () => {
  test("counts old and new numbers from the header: context has both, a deletion only old, an addition only new", () => {
    const lines = numberLines(hunk("@@ -10,4 +20,5 @@ function main()", [["ctx", "a"], ["del", "b"], ["add", "B"], ["add", "B2"], ["ctx", "c"]]));
    expect(lines.map((l) => [l.kind, l.old, l.new])).toEqual([
      ["ctx", 10, 20],
      ["del", 11, null],
      ["add", null, 21],
      ["add", null, 22],
      ["ctx", 12, 23],
    ]);
  });

  test("a header without counts (one-line hunks) still numbers, and an unparsable header numbers nothing", () => {
    expect(numberLines(hunk("@@ -0,0 +1 @@", [["add", "hi"]]))[0]).toMatchObject({ old: null, new: 1 });
    expect(numberLines(hunk("@@ -3 +3 @@", [["del", "x"], ["add", "y"]])).map((l) => [l.old, l.new])).toEqual([
      [3, null],
      [null, 3],
    ]);
    expect(numberLines(hunk("garbage", [["ctx", "a"]]))[0]).toMatchObject({ old: null, new: null });
  });
});

describe("splitRows and partners", () => {
  test("a deletion run pairs with the addition run after it, the longer side left with blanks", () => {
    const lines = numberLines(hunk("@@ -1,4 +1,3 @@", [["ctx", "a"], ["del", "b"], ["del", "c"], ["add", "B"], ["ctx", "d"]]));
    const rows = splitRows(lines).map(({ left, right }) => [left?.text ?? null, right?.text ?? null]);
    expect(rows).toEqual([
      ["a", "a"],
      ["b", "B"],
      ["c", null],
      ["d", "d"],
    ]);
    const pairs = partners(lines);
    expect(pairs.get(lines[1]!)?.text).toBe("B");
    expect(pairs.get(lines[3]!)?.text).toBe("b");
    expect(pairs.has(lines[2]!), "an unpaired deletion marks nothing").toBe(false);
  });
});

describe("changedRange", () => {
  const marked = (a: string, b: string) => {
    const r = changedRange(a, b);
    return [a.slice(r.start, r.endA), b.slice(r.start, r.endB)];
  };

  test("marks what lies between the shared prefix and suffix", () => {
    expect(marked("const a = 1;", "const b = 1;")).toEqual(["a", "b"]);
    expect(marked("retry(3)", "retry(5)")).toEqual(["3", "5"]);
  });

  test("widens to whole words, so a changed suffix marks the word", () => {
    expect(marked("let total = 1", "let totals = 1")).toEqual(["total", "totals"]);
    expect(marked("x = foo", "x = foo2")).toEqual(["foo", "foo2"]);
  });

  test("an inserted space next to a word marks only the space", () => {
    expect(marked("ab cd", "ab  cd")).toEqual(["", " "]);
  });

  test("identical lines mark nothing", () => {
    expect(marked("same", "same")).toEqual(["", ""]);
  });
});

describe("buildTree", () => {
  const file = (path: string): DiffFile => ({ path, status: "modified", binary: false, additions: 1, deletions: 0, hunks: [], notices: [] });

  test("groups by folder and folds a folder holding only a folder into it", () => {
    const tree = buildTree([file("apps/web/src/a.ts"), file("apps/web/src/b.ts"), file("README.md")]);
    expect(tree.map((n) => [n.name, n.file?.path ?? null])).toEqual([
      ["apps/web/src", null],
      ["README.md", "README.md"],
    ]);
    expect(tree[0]!.children.map((n) => n.name)).toEqual(["a.ts", "b.ts"]);
  });

  test("a file and a folder of the same name stay apart", () => {
    const tree = buildTree([file("lib"), file("lib/x.ts")]);
    expect(tree.map((n) => [n.name, n.file === null])).toEqual([
      ["lib", false],
      ["lib", true],
    ]);
  });
});

describe("lineCodes", () => {
  test("keys every commentable line by its anchor: new lines and context by new number, removed lines by old", () => {
    const codes = lineCodes(new Map([["a.ts", [{ lines: numberLines(hunk("@@ -1,2 +1,2 @@", [["ctx", "keep"], ["del", "was"], ["add", "is"]])) }]]]));
    expect(codes.get(anchorKey({ path: "a.ts", side: "new", line: 1 }))).toBe("keep");
    expect(codes.get(anchorKey({ path: "a.ts", side: "old", line: 2 }))).toBe("was");
    expect(codes.get(anchorKey({ path: "a.ts", side: "new", line: 2 }))).toBe("is");
    expect(codes.has(anchorKey({ path: "a.ts", side: "new", line: 3 })), "a line past the hunk is not in the diff").toBe(false);
    expect(codes.has(anchorKey({ path: "b.ts", side: "new", line: 1 })), "nor is a file the diff lost").toBe(false);
  });
});
