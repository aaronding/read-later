import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { createTestDb, createTestUser } from "@/test/db";
import {
  bumpWordbookLookup,
  deleteWordbookEntry,
  findWordbookEntryByTerm,
  getWordbookEntry,
  getWordbookSettings,
  listWordbookEntries,
  normalizeTerm,
  saveWordbookEntry,
  saveWordbookSettings,
  serializeWordEntry,
  updateWordbookEntry,
} from "./wordbook";
import { buildWordsExportPayload, exportWordsToCsv, exportWordsToMarkdown } from "./wordbook-export";
import { DEFAULT_WORDBOOK_PREFS } from "./wordbook-prefs";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  await createTestUser(db);
  await createTestUser(db, "other@example.com", "user-2");
});
afterAll(() => close());

describe("wordbook settings", () => {
  it("returns defaults until saved", async () => {
    expect(await getWordbookSettings(db, "user-1")).toEqual(DEFAULT_WORDBOOK_PREFS);
  });

  it("saves partial updates and isolates per user", async () => {
    const saved = await saveWordbookSettings(db, "user-1", {
      secondLang: "ja",
      accent: "en-GB",
      autoSaveOnDefine: true,
    });
    expect(saved).toEqual({
      ...DEFAULT_WORDBOOK_PREFS,
      secondLang: "ja",
      accent: "en-GB",
      autoSaveOnDefine: true,
    });
    expect(await getWordbookSettings(db, "user-1")).toEqual(saved);
    expect(await getWordbookSettings(db, "user-2")).toEqual(DEFAULT_WORDBOOK_PREFS);
  });
});

describe("wordbook entries", () => {
  it("normalizes terms consistently", () => {
    expect(normalizeTerm("  Play   It By Ear ")).toBe("play it by ear");
  });

  it("saves, deduplicates by normalized term, and bumps lookupCount while keeping notes", async () => {
    const first = await saveWordbookEntry(db, "user-1", {
      term: "spinoff",
      ipaUs: "/ˈspɪn.ɑːf/",
      ipaUk: "/ˈspɪn.ɒf/",
      respelling: "SPIN-off",
      meaning: "A show or product derived from an existing one.",
      secondLangGloss: "衍生剧",
      tags: ["TV-Film", "noun", "verb"],
      note: "Heard on podcast",
    });
    expect(first.existed).toBe(false);
    expect(first.entry.lookupCount).toBe(1);
    expect(first.entry.tags).toEqual(["tv-film"]);
    expect(first.entry.note).toBe("Heard on podcast");

    const second = await saveWordbookEntry(db, "user-1", {
      term: "  Spinoff ",
      meaning: "A show or product derived from an existing one.",
      contextSentence: "Better Call Saul is a spinoff.",
      tags: ["business"],
    });
    expect(second.existed).toBe(true);
    expect(second.entry.id).toBe(first.entry.id);
    expect(second.entry.lookupCount).toBe(2);
    expect(second.entry.note).toBe("Heard on podcast");
    expect(second.entry.contextSentence).toBe("Better Call Saul is a spinoff.");
    expect(second.entry.tags).toEqual(["tv-film", "business"]);

    // Isolated from user-2
    expect(await findWordbookEntryByTerm(db, "user-2", "spinoff")).toBeNull();
    expect(await listWordbookEntries(db, "user-2")).toEqual([]);

    // Instant cache-hit bump increments lookupCount without overwriting fields
    const bumped = await bumpWordbookLookup(db, "user-1", first.entry.id);
    expect(bumped?.lookupCount).toBe(3);
    expect(bumped?.note).toBe("Heard on podcast");
  });

  it("updates status, edits and clears personal note, and deletes scoped to user", async () => {
    const created = await saveWordbookEntry(db, "user-1", {
      term: "ubiquitous",
      meaning: "Present everywhere.",
      secondLangGloss: "无处不在的",
    });

    const updated = await updateWordbookEntry(db, "user-1", created.entry.id, {
      status: "known",
      note: "Great formal word",
      reviewed: true,
    });
    expect(updated?.status).toBe("known");
    expect(updated?.note).toBe("Great formal word");
    expect(updated?.lastReviewedAt).toBeInstanceOf(Date);

    // Clear note
    const cleared = await updateWordbookEntry(db, "user-1", created.entry.id, { note: "" });
    expect(cleared?.note).toBe("");

    // Another user cannot delete or read it
    expect(await deleteWordbookEntry(db, "user-2", created.entry.id)).toBe(false);
    expect(await getWordbookEntry(db, "user-2", created.entry.id)).toBeNull();

    // Owner can delete it
    expect(await deleteWordbookEntry(db, "user-1", created.entry.id)).toBe(true);
    expect(await getWordbookEntry(db, "user-1", created.entry.id)).toBeNull();
  });

  it("exports entries as Excel-safe UTF-8 CSV and readable Markdown", async () => {
    const rows = await listWordbookEntries(db, "user-1");
    const serialized = rows.map(serializeWordEntry);
    const prefs = await getWordbookSettings(db, "user-1");
    const payload = buildWordsExportPayload(serialized, prefs);

    const csv = exportWordsToCsv(payload.words);
    expect(csv.startsWith("\uFEFFTerm,Second Language,")).toBe(true);
    expect(csv).toContain("spinoff,衍生剧");
    expect(csv).toContain("Heard on podcast");

    const md = exportWordsToMarkdown(payload);
    expect(md).toContain("## spinoff — 衍生剧");
    expect(md).toContain("SPIN-off");
    expect(md).toContain("Heard on podcast");
  });
});
