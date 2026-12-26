import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLiveVendorPrices, resolveVendorPrice } from "./model-pricing";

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
});
