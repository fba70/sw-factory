import type { DiffFile } from "@factory/driver/lens";

export type Hunk = DiffFile["hunks"][number];
export type LineKind = Hunk["lines"][number]["kind"];

/** A diff line with the numbers it has in the base (`old`) and the work tree (`new`); an added line has no old number, a deleted one no new. */
export interface Line {
  kind: LineKind;
  text: string;
  old: number | null;
  new: number | null;
}

const HUNK_START = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The Lens sends no line numbers, so they count up from the hunk's `@@ -a,b +c,d @@` header. A header that does not parse numbers nothing. */
export function numberLines(hunk: Hunk): Line[] {
  const start = HUNK_START.exec(hunk.header);
  let old = start ? Number(start[1]) : null;
  let next = start ? Number(start[2]) : null;
  return hunk.lines.map((line) => {
    const row: Line = { kind: line.kind, text: line.text, old: line.kind === "add" ? null : old, new: line.kind === "del" ? null : next };
    if (old !== null && line.kind !== "add") old++;
    if (next !== null && line.kind !== "del") next++;
    return row;
  });
}

export interface SplitRow {
  left: Line | null;
  right: Line | null;
}

/** Context lines sit on both sides. A run of deletions and the run of additions after it pair up row by row, the longer run left with blanks. */
export function splitRows(lines: readonly Line[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === "ctx") {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }
    const dels: Line[] = [];
    const adds: Line[] = [];
    while (lines[i]?.kind === "del") dels.push(lines[i++]!);
    while (lines[i]?.kind === "add") adds.push(lines[i++]!);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return rows;
}

/** Each deleted line and the added line that replaced it, both ways, so either side can mark what changed. */
export function partners(lines: readonly Line[]): Map<Line, Line> {
  const map = new Map<Line, Line>();
  for (const { left, right } of splitRows(lines)) {
    if (left?.kind === "del" && right?.kind === "add") {
      map.set(left, right);
      map.set(right, left);
    }
  }
  return map;
}

const WORD = /[\w$]/;
const isWord = (char: string | undefined) => char !== undefined && WORD.test(char);

/**
 * The part of `a` and `b` between their shared prefix and shared suffix, as `[start, endA)` in `a` and `[start, endB)` in `b`.
 * Both ends widen to whole words, so `total` against `totals` marks the word, not the `s`.
 */
export function changedRange(a: string, b: string): { start: number; endA: number; endB: number } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const splitsWordAtStart = () => isWord(a[start - 1]) && (isWord(a[start]) || isWord(b[start]));
  while (start > 0 && splitsWordAtStart()) start--;
  const splitsWordAtEnd = () => isWord(a[a.length - end]) && (isWord(a[a.length - end - 1]) || isWord(b[b.length - end - 1]));
  while (end > 0 && splitsWordAtEnd()) end--;
  return { start, endA: a.length - end, endB: b.length - end };
}

export type Side = "old" | "new";

/** Where a comment sits: a line of a file, in the work tree or, for a deleted line, in the base. */
export interface Anchor {
  path: string;
  side: Side;
  line: number;
}

export function anchorOf(path: string, line: Line): Anchor | null {
  if (line.new !== null) return { path, side: "new", line: line.new };
  if (line.old !== null) return { path, side: "old", line: line.old };
  return null;
}

export const sameAnchor = (a: Anchor, b: Anchor) => a.path === b.path && a.side === b.side && a.line === b.line;

export const anchorKey = ({ path, side, line }: Anchor) => `${side}:${line}:${path}`;

/** Each line a comment can sit on, by anchorKey, with its text: a draft whose key is missing is on a line no longer in the diff. */
export function lineCodes(hunks: ReadonlyMap<string, readonly { lines: readonly Line[] }[]>): Map<string, string> {
  const code = new Map<string, string>();
  for (const [path, numbered] of hunks)
    for (const hunk of numbered)
      for (const line of hunk.lines) {
        const anchor = anchorOf(path, line);
        if (anchor) code.set(anchorKey(anchor), line.text);
      }
  return code;
}

export interface TreeNode {
  name: string;
  path: string;
  file: DiffFile | null;
  children: TreeNode[];
}

/** Files grouped by folder, with a folder that holds only one folder folded into it (`src/lib`), as a code host shows them. */
export function buildTree(files: readonly DiffFile[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", file: null, children: [] };
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let node = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      let child = node.children.find((c) => c.name === part && (c.file !== null) === last);
      if (!child) {
        child = { name: part, path: parts.slice(0, i + 1).join("/"), file: last ? file : null, children: [] };
        node.children.push(child);
      }
      node = child;
    });
  }
  const squash = (node: TreeNode): TreeNode => {
    const only = node.children[0];
    if (node.file === null && node.children.length === 1 && only && only.file === null) return squash({ ...only, name: `${node.name}/${only.name}` });
    return { ...node, children: node.children.map(squash) };
  };
  return root.children.map(squash);
}
