const isWordStart = (text: string, at: number) => at === 0 || /[\s/_.:#-]/.test(text[at - 1] ?? "");

/** A subsequence may spread over at most this many characters per query letter, so letters scattered across a long title never match. */
const SPAN_PER_LETTER = 3;

/** The tightest subsequence of `letters` in `text`: the match ending earliest from each start, scored by adjacency and word starts. */
function subsequenceScore(letters: string, text: string): number | null {
  let best: number | null = null;
  for (let start = text.indexOf(letters[0] ?? ""); start !== -1; start = text.indexOf(letters[0] ?? "", start + 1)) {
    let score = isWordStart(text, start) ? 3 : 1;
    let previous = start;
    for (const char of letters.slice(1)) {
      const found = text.indexOf(char, previous + 1);
      if (found === -1) return best;
      score += found === previous + 1 ? 5 : isWordStart(text, found) ? 3 : 1;
      previous = found;
    }
    if (previous - start + 1 <= letters.length * SPAN_PER_LETTER) best = Math.max(best ?? 0, score);
  }
  return best;
}

/**
 * How well `query` matches `text`, higher is better, or null for no match.
 * A prefix beats a substring at a word start, which beats any other substring, which beats a tight subsequence.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (q === "") return 0;
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at === 0) return 3000 - t.length;
  if (at > 0) return (isWordStart(t, at) ? 2000 : 1000) - at;
  const score = subsequenceScore(q.replace(/\s+/g, ""), t);
  return score === null ? null : Math.min(score, 999);
}

/** The best score over all of an item's fields, or null when none matches. */
export const bestScore = (query: string, fields: readonly string[]): number | null =>
  fields.reduce<number | null>((best, field) => {
    const score = fuzzyScore(query, field);
    return score !== null && (best === null || score > best) ? score : best;
  }, null);

/** The items that match, best first. Ties keep their input order. */
export function rank<T>(query: string, items: readonly T[], fields: (item: T) => readonly string[]): { item: T; score: number }[] {
  return items
    .flatMap((item) => {
      const score = bestScore(query, fields(item));
      return score === null ? [] : [{ item, score }];
    })
    .sort((a, b) => b.score - a.score);
}
