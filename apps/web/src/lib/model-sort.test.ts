import { describe, expect, it } from "vitest";
import { formatReleaseDate, sortCatalogModels, type SortableCatalogModel } from "./model-sort";

const makeModel = (overrides: Partial<SortableCatalogModel> & { id: string }): SortableCatalogModel => ({
  provider: "google",
  label: overrides.id,
  visibility: "discovered",
  inputPriceUsd: null,
  outputPriceUsd: null,
  releasedAt: null,
  ...overrides,
});

describe("sortCatalogModels", () => {
  const sample: SortableCatalogModel[] = [
    makeModel({ id: "opus-5-6", provider: "anthropic", label: "Claude Opus 5.6", inputPriceUsd: 4, outputPriceUsd: 20, releasedAt: "2026-12-21T18:00:00Z", visibility: "discovered" }),
    makeModel({ id: "sonnet-5-6", provider: "anthropic", label: "Claude Sonnet 5.6", inputPriceUsd: 2, outputPriceUsd: 10, releasedAt: "2026-12-21T09:00:00Z", visibility: "discovered" }),
    makeModel({ id: "helium", provider: "google", label: "Gemini Helium", inputPriceUsd: 1.5, outputPriceUsd: 7.5, releasedAt: "2026-12-18T00:00:00Z", visibility: "public" }),
    makeModel({ id: "unpriced-new", provider: "google", label: "Gemini Experimental", inputPriceUsd: null, outputPriceUsd: null, releasedAt: "2026-12-18T00:00:00Z", visibility: "discovered" }),
    makeModel({ id: "flash-lite", provider: "google", label: "Gemini 3.5 Flash-Lite", inputPriceUsd: 0.3, outputPriceUsd: 2.5, releasedAt: "2026-07-21T00:00:00Z", visibility: "admin" }),
    makeModel({ id: "undated", provider: "google", label: "Legacy Model", inputPriceUsd: 0.1, outputPriceUsd: 0.4, releasedAt: null, visibility: "retired" }),
  ];

  it("sorts by release date desc, then price asc by default (tying same-day releases by UTC date)", () => {
    const sorted = sortCatalogModels(sample, "release_desc_price_asc");
    expect(sorted.map((m) => m.id)).toEqual([
      "sonnet-5-6",   // 2026-12-21, $2 (cheaper than opus-5-6 on same day)
      "opus-5-6",     // 2026-12-21, $4
      "helium",       // 2026-12-18, $1.50
      "unpriced-new", // 2026-12-18, unpriced after priced
      "flash-lite",   // 2026-07-21, $0.30
      "undated",      // no release date goes last
    ]);
  });

  it("sorts by oldest release date first while keeping undated rows last", () => {
    const sorted = sortCatalogModels(sample, "release_asc");
    expect(sorted.map((m) => m.id)).toEqual([
      "flash-lite",
      "helium",
      "unpriced-new",
      "sonnet-5-6",
      "opus-5-6",
      "undated",
    ]);
  });

  it("sorts by price ascending and descending while keeping unpriced models at the bottom", () => {
    expect(sortCatalogModels(sample, "price_asc").map((m) => m.id)).toEqual([
      "undated",      // $0.10
      "flash-lite",   // $0.30
      "helium",       // $1.50
      "sonnet-5-6",   // $2.00
      "opus-5-6",     // $4.00
      "unpriced-new", // unpriced last
    ]);

    expect(sortCatalogModels(sample, "price_desc").map((m) => m.id)).toEqual([
      "opus-5-6",     // $4.00
      "sonnet-5-6",   // $2.00
      "helium",       // $1.50
      "flash-lite",   // $0.30
      "undated",      // $0.10
      "unpriced-new", // unpriced still last
    ]);
  });

  it("sorts by visibility order and formats UTC dates cleanly", () => {
    expect(sortCatalogModels(sample, "visibility").map((m) => m.id)).toEqual([
      "helium",       // public
      "flash-lite",   // admin
      "sonnet-5-6",   // discovered (newest, cheapest)
      "opus-5-6",     // discovered
      "unpriced-new", // discovered
      "undated",      // retired
    ]);
    expect(formatReleaseDate("2026-12-18T15:30:00Z")).toBe("2026-12-18");
    expect(formatReleaseDate(null)).toBeNull();
  });
});
