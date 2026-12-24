/** A 5-pixel-high bitmap font, one string per pixel row, `#` lit. */
const FONT: Record<string, readonly string[]> = {
  a: [".##.", "#..#", "####", "#..#", "#..#"],
  c: [".###", "#...", "#...", "#...", ".###"],
  f: ["####", "#...", "###.", "#...", "#..."],
  h: ["#..#", "#..#", "####", "#..#", "#..#"],
  l: ["#...", "#...", "#...", "#...", "####"],
  m: ["#...#", "##.##", "#.#.#", "#...#", "#...#"],
  o: [".##.", "#..#", "#..#", "#..#", ".##."],
  r: ["###.", "#..#", "###.", "#.#.", "#..#"],
  s: [".###", "#...", ".##.", "...#", "###."],
  t: ["###", ".#.", ".#.", ".#.", ".#."],
  y: ["#.#", "#.#", ".#.", ".#.", ".#."],
  "0": [".##.", "#..#", "#..#", "#..#", ".##."],
  "4": ["#..#", "#..#", "####", "...#", "...#"],
  " ": ["..", "..", "..", "..", ".."],
};

const HALF = { "11": "█", "10": "▀", "01": "▄", "00": " " } as const;

/** Draws `text` in the bitmap font with half blocks, two pixel rows per text row, one blank pixel column between letters. */
export function blockText(text: string): string {
  const glyphs = [...text.toLowerCase()].map((char) => {
    const glyph = FONT[char];
    if (!glyph) throw new Error(`blockText has no glyph for ${JSON.stringify(char)}`);
    return glyph;
  });
  const pixels = Array.from({ length: 5 }, (_, row) => glyphs.map((glyph) => glyph[row]).join("."));
  const lines: string[] = [];
  for (let row = 0; row < pixels.length; row += 2) {
    const top = pixels[row]!;
    const bottom = pixels[row + 1] ?? ".".repeat(top.length);
    lines.push([...top].map((pixel, x) => HALF[`${pixel === "#" ? 1 : 0}${bottom[x] === "#" ? 1 : 0}` as keyof typeof HALF]).join(""));
  }
  return lines.join("\n");
}

export const WORDMARK = `${blockText("marshal")}\n\n${blockText("factory")}`;

export const NOT_FOUND_MARK = blockText("404");

/** A flat braille trace: the signal of a factory with nothing to report. */
export const FLAT_LINE = "⠒".repeat(6);
