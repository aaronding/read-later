import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";
import { aiModels, jobs, userSettings } from "@/db/schema";
import { createTestDb, createTestUser } from "@/test/db";
import {
  checkProviderHealth,
  fetchVendorModels,
  getCatalogModelRuntime,
  getModelDefaults,
  getModelHistory,
  getUserSelectionCounts,
  listCatalogModels,
  listSelectableModels,
  replaceModelForAllUsers,
  setCategoryDefaults,
  updateModelMetadata,
  updateModelVisibility,
} from "./model-catalog";
import { getSettings, getSettingsView, updateSettings } from "./settings";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  await createTestUser(db, "admin@example.com", "admin-1");
  await createTestUser(db, "user@example.com", "user-1");
  await createTestUser(db, "user2@example.com", "user-2");
});
afterAll(() => close());

describe("model catalog", () => {
  it("seeds the 5 built-in models as public with defaults", async () => {
    const models = await listCatalogModels(db);
    expect(models.map((m) => m.id).sort()).toEqual([
      "claude-haiku-5-5",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "gemini-4-hydrogen",
      "gemini-4-neon",
    ]);
    const defaults = await getModelDefaults(db);
    expect(defaults).toEqual({
      summary: "claude-sonnet-5-5",
      translation: "claude-sonnet-5-5",
      qa: "gemini-4-hydrogen",
      wordbook: "gemini-4-hydrogen",
      youtube: "gemini-4-hydrogen",
    });
  });

  it("filters admin-only models out of regular user selectable lists", async () => {
    await updateModelVisibility(db, "claude-opus-5-5", "admin", "admin@example.com");

    const userModels = await listSelectableModels(db, { isAdmin: false });
    const adminModels = await listSelectableModels(db, { isAdmin: true });
    expect(userModels.some((m) => m.id === "claude-opus-5-5")).toBe(false);
    expect(adminModels.some((m) => m.id === "claude-opus-5-5")).toBe(true);
  });

  it("prevents retiring or hiding a model that is assigned as a category default", async () => {
    await expect(updateModelVisibility(db, "claude-sonnet-5-5", "retired", "admin@example.com")).rejects.toThrow(
      /default/,
    );
    await expect(updateModelVisibility(db, "gemini-4-hydrogen", "admin", "admin@example.com")).rejects.toThrow(
      /default/,
    );
  });

  it("validates that category defaults must be public and video-capable for YouTube", async () => {
    await expect(
      setCategoryDefaults(db, { summary: "claude-opus-5-5" }, "admin-1", "admin@example.com"),
    ).rejects.toThrow(/public/);

    await expect(
      setCategoryDefaults(db, { youtube: "claude-sonnet-5-5" }, "admin-1", "admin@example.com"),
    ).rejects.toThrow(/video/);

    await setCategoryDefaults(db, { youtube: "gemini-4-neon" }, "admin-1", "admin@example.com");
    expect((await getModelDefaults(db)).youtube).toBe("gemini-4-neon");

    // Restoring default back to gemini-4-hydrogen
    await setCategoryDefaults(db, { youtube: "gemini-4-hydrogen" }, "admin-1", "admin@example.com");
  });

  it("updates pricing and capabilities while protecting YouTube default video support", async () => {
    await expect(
      updateModelMetadata(db, "gemini-4-hydrogen", { supportsVideo: false }, "admin@example.com"),
    ).rejects.toThrow(/video/);

    await updateModelMetadata(
      db,
      "claude-opus-5-5",
      { inputPriceUsd: 4.5, outputPriceUsd: 22.5 },
      "admin@example.com",
    );
    const [updated] = await db.select().from(aiModels).where(eq(aiModels.id, "claude-opus-5-5"));
    expect(updated?.inputPriceUsd).toBe(4.5);
    expect(updated?.outputPriceUsd).toBe(22.5);
  });

  it("falls back to Default automatically when a user's saved model becomes unavailable", async () => {
    await updateSettings(db, "user-1", { defaultModel: "claude-opus-5-5", qaModel: "claude-haiku-5-5" });

    // user-1 is not admin, so claude-opus-5-5 is unavailable to them
    const view = await getSettingsView(db, "user-1", { isAdmin: false });
    expect(view.unavailableCategories).toEqual([{ feature: "summary", modelId: "claude-opus-5-5" }]);
    expect(view.resolved.defaultModel).toBe("claude-sonnet-5-5");
    expect(view.resolved.qaModel).toBe("claude-haiku-5-5");

    // When a model is marked unavailable globally, getSettings() resolves it to default
    await db.update(aiModels).set({ available: false }).where(eq(aiModels.id, "claude-haiku-5-5"));
    const resolved = await getSettings(db, "user-1");
    expect(resolved.qaModel).toBe("gemini-4-hydrogen");

    // Restore availability
    await db.update(aiModels).set({ available: true }).where(eq(aiModels.id, "claude-haiku-5-5"));
  });

  it("bulk-replaces user selections and queued jobs, and logs history", async () => {
    await updateSettings(db, "user-2", {
      defaultModel: "claude-haiku-5-5",
      translationModel: "claude-haiku-5-5",
    });
    await db.insert(jobs).values({
      userId: "user-2",
      type: "summarize",
      status: "queued",
      payload: { model: "claude-haiku-5-5" },
    });

    const countsBefore = await getUserSelectionCounts(db);
    expect(countsBefore["claude-haiku-5-5"]?.totalUsers).toBe(2);

    const res = await replaceModelForAllUsers(db, {
      fromModelId: "claude-haiku-5-5",
      toModelId: null, // Default
      updateQueuedJobs: true,
      actorEmail: "admin@example.com",
    });
    expect(res.summary).toBe(1);
    expect(res.translation).toBe(1);
    expect(res.qa).toBe(1);
    expect(res.queuedJobs).toBe(1);

    const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, "user-2"));
    expect(row?.defaultModel).toBeNull();
    expect(row?.translationModel).toBeNull();

    const [job] = await db.select().from(jobs).where(eq(jobs.userId, "user-2"));
    expect(job?.payload).toMatchObject({ model: "claude-sonnet-5-5" });

    const history = await getModelHistory(db);
    expect(history.some((h) => h.eventType === "replaced")).toBe(true);
    expect(history.some((h) => h.eventType === "visibility")).toBe(true);
    expect(history.some((h) => h.eventType === "default")).toBe(true);
    expect(history.some((h) => h.eventType === "pricing")).toBe(true);
  });

  it("checks provider health and detects out-of-credit errors", async () => {
    const savedAnthropic = process.env.ANTHROPIC_API_KEY;
    const savedGemini = process.env.GEMINI_API_KEY;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("anthropic.com")) {
        return new Response(
          JSON.stringify({ error: { message: "Your credit balance is too low to access the Anthropic API." } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ candidates: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    try {
      process.env.ANTHROPIC_API_KEY = "sk-ant-test";
      process.env.GEMINI_API_KEY = "gemini-test";
      const results = await checkProviderHealth(db);
      const anthropic = results.find((r) => r.provider === "anthropic");
      const google = results.find((r) => r.provider === "google");

      expect(anthropic).toMatchObject({ configured: true, ok: false, outOfCredit: true, status: 400 });
      expect(google).toMatchObject({ configured: true, ok: true, outOfCredit: false, status: 200 });
    } finally {
      fetchMock.mockRestore();
      if (savedAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = savedAnthropic;
      if (savedGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = savedGemini;
    }
  });

  it("populates pricing on newly discovered models, backfills unpriced rows, preserves admin edits, and paginates", async () => {
    const savedAnthropic = process.env.ANTHROPIC_API_KEY;
    const savedGemini = process.env.GEMINI_API_KEY;

    // Seed an already-discovered but unpriced gemini-helium row (simulating older vendor fetch).
    await db
      .insert(aiModels)
      .values({
        id: "gemini-helium",
        provider: "google",
        label: "Gemini Helium",
        shortLabel: "Helium",
        visibility: "discovered",
        supportsVideo: true,
        serverFallback: false,
        inputPriceUsd: null,
        outputPriceUsd: null,
        available: true,
      })
      .onConflictDoNothing();

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("models.dev/api.json")) {
        return new Response(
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
            anthropic: {
              models: {
                "claude-opus-5-6": { id: "claude-opus-5-6", release_date: "2026-12-21", cost: { input: 4, output: 20 } },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.anthropic.com/v1/models")) {
        if (url.includes("after_id=claude-opus-5-5")) {
          return new Response(
            JSON.stringify({
              data: [
                { id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", created_at: "2026-09-28T00:00:00Z" },
                { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", created_at: "2026-10-07T00:00:00Z" },
                { id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-12-21T16:00:00Z" },
              ],
              has_more: false,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-09-22T00:00:00Z" }],
            has_more: true,
            last_id: "claude-opus-5-5",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("generativelanguage.googleapis.com/v1beta/models")) {
        if (url.includes("pageToken=page-2")) {
          return new Response(
            JSON.stringify({
              models: [
                { name: "models/gemini-live-priced", displayName: "Gemini Live Priced", supportedGenerationMethods: ["generateContent"] },
                { name: "models/gemini-3.8-flash-tts", displayName: "Gemini 3.8 Flash TTS", supportedGenerationMethods: ["generateContent"] },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            models: [
              { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon", supportedGenerationMethods: ["generateContent"] },
              { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", supportedGenerationMethods: ["generateContent"] },
              { name: "models/gemini-helium", displayName: "Gemini Helium", supportedGenerationMethods: ["generateContent"] },
              { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", supportedGenerationMethods: ["generateContent"] },
            ],
            nextPageToken: "page-2",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    try {
      process.env.ANTHROPIC_API_KEY = "sk-ant-test";
      process.env.GEMINI_API_KEY = "gemini-test";
      const result = await fetchVendorModels(db, "admin@example.com");

      expect(result.errors).toEqual([]);
      expect(result.discovered).toEqual(
        expect.arrayContaining(["claude-opus-5-6", "gemini-3.8-flash", "gemini-live-priced", "gemini-3.8-flash-tts"]),
      );
      expect(result.pricedUpdated).toContain("gemini-helium");

      const helium = await getCatalogModelRuntime(db, "gemini-helium");
      expect(helium?.price).toEqual({ input: 1.5, output: 7.5 });

      const flash38 = await getCatalogModelRuntime(db, "gemini-3.8-flash");
      expect(flash38?.price).not.toBeNull();

      const livePriced = await getCatalogModelRuntime(db, "gemini-live-priced");
      expect(livePriced?.price).toEqual({ input: 0.4, output: 1.6 });

      const opus56 = await getCatalogModelRuntime(db, "claude-opus-5-6");
      expect(opus56).toMatchObject({ provider: "anthropic", serverFallback: true, price: { input: 4, output: 20 } });

      // Existing admin-edited price on claude-opus-5-5 (4.5 / 22.5 from earlier test) is preserved.
      const opus55 = await getCatalogModelRuntime(db, "claude-opus-5-5");
      expect(opus55?.price).toEqual({ input: 4.5, output: 22.5 });

      // Release dates are captured from Anthropic created_at, models.dev, and curated Google dates.
      const catalog = await listCatalogModels(db);
      const byId = new Map(catalog.map((m) => [m.id, m]));
      expect(byId.get("claude-opus-5-6")?.releasedAt?.toISOString().slice(0, 10)).toBe("2026-12-21");
      expect(byId.get("gemini-live-priced")?.releasedAt?.toISOString().slice(0, 10)).toBe("2026-12-20");
      expect(byId.get("gemini-helium")?.releasedAt?.toISOString().slice(0, 10)).toBe("2026-12-18");
      expect(byId.get("gemini-4-neon")?.releasedAt?.toISOString().slice(0, 10)).toBe("2026-11-18");

      // Default catalog order puts newest release dates first.
      expect(catalog.slice(0, 3).map((m) => m.id)).toEqual(["claude-opus-5-6", "gemini-live-priced", "gemini-helium"]);

      // TTS models should not be flagged as YouTube video-capable.
      expect(byId.get("gemini-3.8-flash-tts")?.supportsVideo).toBe(false);
    } finally {
      fetchMock.mockRestore();
      if (savedAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = savedAnthropic;
      if (savedGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = savedGemini;
    }
  });
});
