/**
 * Optimal string alignment (Damerau-Levenshtein) distance: counts insertions,
 * deletions, substitutions, and adjacent character transpositions (e.g. "appel"
 * <-> "apple" has distance 1).
 */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        dp[i - 1]![j]! + 1, // deletion
        dp[i]![j - 1]! + 1, // insertion
        dp[i - 1]![j - 1]! + cost, // substitution
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2]![j - 2]! + 1); // transposition
      }
      dp[i]![j] = best;
    }
  }
  return dp[m]![n]!;
}

function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function maxEditsFor(tokenLength: number): number {
  if (tokenLength < 4) return 0;
  if (tokenLength < 7) return 1;
  return 2;
}

/**
 * Matches a query against one or more text fields:
 * 1. Exact case-insensitive substring match (handles CJK and phrases).
 * 2. Otherwise, every query token must match at least one candidate token via
 *    substring or typo-tolerant Damerau-Levenshtein distance ("appel" -> "apple").
 */
export function fuzzyMatches(query: string, fields: (string | null | undefined)[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const nonEmpty = fields.filter((f): f is string => Boolean(f && f.trim()));
  if (nonEmpty.length === 0) return false;

  const joined = nonEmpty.join(" ").toLowerCase();
  if (joined.includes(q)) return true;

  const queryTokens = tokenize(q);
  if (queryTokens.length === 0) return false;

  const candidateTokens = [...new Set(tokenize(joined))];
  if (candidateTokens.length === 0) return false;

  return queryTokens.every((qt) => {
    const allowed = maxEditsFor(qt.length);
    return candidateTokens.some((ct) => {
      if (ct.includes(qt)) return true;
      if (allowed === 0) return false;
      if (Math.abs(ct.length - qt.length) > allowed) return false;
      return damerauLevenshtein(qt, ct) <= allowed;
    });
  });
}
