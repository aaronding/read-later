import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { userAppearance, userSettings } from "@/db/schema";
import { createTestDb, createTestUser } from "@/test/db";
import { DEFAULT_APPEARANCE } from "./appearance";
import { getAppearance, getSettings, saveAppearance, updateSettings } from "./settings";
import { SUMMARY_MODELS, availableModels, initialDefaultModel, qaModel as defaultQaModel } from "@/config/models";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  await createTestUser(db);
  await createTestUser(db, "other@example.com", "user-2");
});
afterAll(() => close());

describe("appearance", () => {
  it("is the default until the user chooses one", async () => {
    expect(await getAppearance(db, "user-1")).toEqual(DEFAULT_APPEARANCE);
  });

  it("is saved to the account and replaced by the next choice", async () => {
    await saveAppearance(db, "user-1", { theme: "dark", light: "sepia", dark: "black", font: "literata", summaryFont: "sans" });
    await saveAppearance(db, "user-1", { theme: "system", light: "sepia", dark: "midnight", font: "literata", summaryFont: "atkinson" });
    expect(await getAppearance(db, "user-1")).toEqual({
      theme: "system",
      light: "sepia",
      dark: "midnight",
      font: "literata",
      summaryFont: "atkinson",
    });
    expect(await db.select().from(userAppearance)).toHaveLength(1);
  });

  it("belongs to one user only", async () => {
    expect(await getAppearance(db, "user-2")).toEqual(DEFAULT_APPEARANCE);
  });

  it("doesn't create summary settings, so the default model still comes from the environment", async () => {
    expect(await db.select().from(userSettings)).toEqual([]);
  });

  it("falls back to the default for a stored choice that no longer exists, and inherits article font when summary_font is null", async () => {
    await saveAppearance(db, "user-2", { theme: "light", light: "mist", dark: "dusk", font: "sans", summaryFont: "merriweather" });
    await db.update(userAppearance).set({ lightPalette: "neon", summaryFont: null }).where(eq(userAppearance.userId, "user-2"));
    expect(await getAppearance(db, "user-2")).toEqual({
      theme: "light",
      light: DEFAULT_APPEARANCE.light,
      dark: "dusk",
      font: "sans",
      summaryFont: "sans",
    });
  });
});

describe("language", () => {
  it("is saved without fixing the default model, which still comes from the environment", async () => {
    await updateSettings(db, "user-2", { locale: "zh-Hant" });
    const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, "user-2"));
    expect(row).toMatchObject({ locale: "zh-Hant", defaultModel: null, translationModel: null, qaModel: null, wordbookModel: null });
    expect(await getSettings(db, "user-2")).toEqual({
      defaultModel: initialDefaultModel(),
      translationModel: initialDefaultModel(),
      qaModel: defaultQaModel(),
      wordbookModel: defaultQaModel(),
      youtubeModel: "gemini-4-hydrogen",
      locale: "zh-Hant",
    });
  });

  it("is kept when the AI model settings change, and cleared by Automatic", async () => {
    await updateSettings(db, "user-2", {
      defaultModel: "gemini-4-neon",
      translationModel: "gemini-4-hydrogen",
      qaModel: "gemini-4-hydrogen",
      wordbookModel: "gemini-4-hydrogen",
      youtubeModel: "gemini-4-neon",
    });
    expect(await getSettings(db, "user-2")).toEqual({
      defaultModel: "gemini-4-neon",
      translationModel: "gemini-4-hydrogen",
      qaModel: "gemini-4-hydrogen",
      wordbookModel: "gemini-4-hydrogen",
      youtubeModel: "gemini-4-neon",
      locale: "zh-Hant",
    });
    await updateSettings(db, "user-2", { locale: null });
    expect(await getSettings(db, "user-2")).toMatchObject({
      defaultModel: "gemini-4-neon",
      translationModel: "gemini-4-hydrogen",
      locale: null,
    });
  });
});

describe("per-feature models and API-key gating", () => {
  const savedAnthropic = process.env.ANTHROPIC_API_KEY;
  const savedGemini = process.env.GEMINI_API_KEY;
  const savedDefault = process.env.DEFAULT_SUMMARY_MODEL;

  afterEach(() => {
    if (savedAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedAnthropic;
    if (savedGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedGemini;
    if (savedDefault === undefined) delete process.env.DEFAULT_SUMMARY_MODEL;
    else process.env.DEFAULT_SUMMARY_MODEL = savedDefault;
  });

  it("gates availableModels and initialDefaultModel by configured provider keys", () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.DEFAULT_SUMMARY_MODEL;
    expect(availableModels()).toEqual([...SUMMARY_MODELS]);
    expect(initialDefaultModel()).toBe("claude-sonnet-5-5");

    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    expect(availableModels()).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(initialDefaultModel()).toBe("claude-sonnet-5-5");

    delete process.env.ANTHROPIC_API_KEY;
    process.env.GEMINI_API_KEY = "gemini-test";
    expect(availableModels()).toEqual(["gemini-4-neon", "gemini-4-hydrogen"]);
    expect(initialDefaultModel()).toBe("gemini-4-neon");

    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    expect(availableModels()).toEqual([...SUMMARY_MODELS]);
  });

  it("defaults translationModel to defaultModel when unset", async () => {
    await updateSettings(db, "user-1", { defaultModel: "gemini-4-neon" });
    const saved = await getSettings(db, "user-1");
    expect(saved.defaultModel).toBe("gemini-4-neon");
    expect(saved.translationModel).toBe("gemini-4-neon");
  });
});
