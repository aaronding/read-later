import { describe, expect, it } from "vitest";
import { damerauLevenshtein, fuzzyMatches } from "./fuzzy";

describe("fuzzy search", () => {
  it("computes Damerau-Levenshtein distance with transpositions", () => {
    expect(damerauLevenshtein("appel", "apple")).toBe(1);
    expect(damerauLevenshtein("spinoof", "spinoff")).toBe(1);
    expect(damerauLevenshtein("ubiqitous", "ubiquitous")).toBe(1);
    expect(damerauLevenshtein("ubiqitos", "ubiquitous")).toBe(2);
  });

  it("matches typos, prefixes, and CJK substrings", () => {
    expect(fuzzyMatches("appel", ["Apple announces new Mac"])).toBe(true);
    expect(fuzzyMatches("spinoof", ["spinoff", "衍生剧"])).toBe(true);
    expect(fuzzyMatches("ubiqitos", ["ubiquitous", "Present everywhere"])).toBe(true);
    expect(fuzzyMatches("衍生剧", ["spinoff", "衍生剧 / 衍生产品"])).toBe(true);
    expect(fuzzyMatches("banana", ["Apple announces new Mac"])).toBe(false);
  });
});
