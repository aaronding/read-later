import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLiveVendorMetadata, fetchLiveVendorPrices, resolveVendorPrice, resolveVendorReleaseDate } from "./model-pricing";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("model pricing resolution", () => {
  it("merges live pricing over curated pricing, preserves longPrompt tiers, and rejects $0/$0 overrides on paid models", () => {
    const live = new Map([
      ["claude-haiku-5-5", { input: 0.12, output: 0.6 }],
      ["gemini-helium", { input: 0, output: 0 }],
      ["gemini-future-model", { input: 0.8, output: 3.2 }],
    ]);

    // Live rate wins on base pricing while keeping Haiku 5.5's curated long-prompt tier.
    expect(resolveVendorPrice("claude-haiku-5-5", live)).toEqual({
      input: 0.12,
      output: 0.6,
      longPrompt: { overInputTokens: 100_000, input: 0.5, output: 2.5 },
    });

    // $0/$0 placeholder from a feed never overwrites a known paid model.
    expect(resolveVendorPrice("gemini-helium", live)).toEqual({ input: 1.5, output: 7.5 });

    // Unknown-to-curated models still get priced from the live feed.
    expect(resolveVendorPrice("gemini-future-model", live)).toEqual({ input: 0.8, output: 3.2 });
  });

  it("returns an empty map cleanly when the live pricing endpoint fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const live = await fetchLiveVendorPrices(["google", "anthropic"]);
    expect(live.size).toBe(0);
    expect(resolveVendorPrice("gemini-helium", live)).toEqual({ input: 1.5, output: 7.5 });
  });

  it("extracts release dates from models.dev and resolves priority cleanly", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          google: {
            models: {
              "gemini-live-priced": {
                id: "gemini-live-priced",
                release_date: "2026-12-20",
                cost: { input: 0.4, output: 1.6 },
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const meta = await fetchLiveVendorMetadata(["google"]);
    expect(meta.releaseDates.get("gemini-live-priced")?.toISOString().slice(0, 10)).toBe("2026-12-20");

    // Direct vendor created_at takes priority over live feed and curated map.
    expect(
      resolveVendorReleaseDate("claude-opus-5-6", {
        vendorCreatedAt: new Date("2026-12-22T00:00:00Z"),
        liveReleaseDates: new Map([["claude-opus-5-6", new Date("2026-12-21T00:00:00Z")]]),
      })
        ?.toISOString()
        .slice(0, 10),
    ).toBe("2026-12-22");

    // Curated fallback works for Google models and date-stamped snapshot IDs.
    expect(resolveVendorReleaseDate("gemini-helium")?.toISOString().slice(0, 10)).toBe("2026-12-18");
    expect(resolveVendorReleaseDate("claude-custom-20260415")?.toISOString().slice(0, 10)).toBe("2026-04-15");
  });
});
