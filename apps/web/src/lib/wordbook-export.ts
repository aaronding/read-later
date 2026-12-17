import { APP_NAME } from "@/config/app";
import type { SerializedWordEntry } from "./wordbook";
import type { WordbookPrefs } from "./wordbook-prefs";

export interface WordsExportPayload {
  app: string;
  format: 1;
  exportedAt: string;
  settings: WordbookPrefs;
  words: SerializedWordEntry[];
}

export function buildWordsExportPayload(
  words: SerializedWordEntry[],
  settings: WordbookPrefs,
): WordsExportPayload {
  return {
    app: APP_NAME,
    format: 1,
    exportedAt: new Date().toISOString(),
    settings,
    words,
  };
}

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Exports Wordbook entries as UTF-8 CSV with a BOM so Excel opens CJK
 * characters cleanly without garbled text.
 */
export function exportWordsToCsv(words: SerializedWordEntry[]): string {
  const headers = [
    "Term",
    "Second Language",
    "Meaning",
    "Second Language Note",
    "IPA (US)",
    "IPA (UK)",
    "Respelling",
    "Register",
    "Examples",
    "Context",
    "Source",
    "Contrast",
    "Collocations",
    "Tags",
    "Status",
    "Lookups",
    "Personal Note",
    "Saved At",
  ];

  const rows = words.map((w) =>
    [
      w.term,
      w.secondLangGloss ?? "",
      w.meaning,
      w.secondLangNote ?? "",
      w.ipaUs ?? "",
      w.ipaUk ?? "",
      w.respelling ?? "",
      w.register ?? "",
      w.examples.join(" | "),
      w.contextSentence ?? "",
      w.sourceTitle ?? "",
      w.contrast ?? "",
      w.collocations.join(", "),
      w.tags.join(", "),
      w.status,
      w.lookupCount,
      w.note,
      w.savedAt.slice(0, 10),
    ]
      .map(csvCell)
      .join(","),
  );

  return `\uFEFF${[headers.map(csvCell).join(","), ...rows].join("\r\n")}\r\n`;
}

/** Exports Wordbook entries as a clean Markdown notebook. */
export function exportWordsToMarkdown(payload: WordsExportPayload): string {
  const lines: string[] = [
    `# ${payload.app} Wordbook`,
    "",
    `Exported ${payload.exportedAt.slice(0, 10)} · ${payload.words.length} ${payload.words.length === 1 ? "entry" : "entries"}`,
    "",
  ];

  for (const w of payload.words) {
    const title = w.secondLangGloss ? `## ${w.term} — ${w.secondLangGloss}` : `## ${w.term}`;
    lines.push(title);

    const metaParts: string[] = [];
    if (w.ipaUs || w.ipaUk) {
      const ipa = w.ipaUs && w.ipaUk && w.ipaUs !== w.ipaUk ? `US ${w.ipaUs} / UK ${w.ipaUk}` : (w.ipaUs ?? w.ipaUk);
      if (ipa) metaParts.push(ipa);
    }
    if (w.respelling) metaParts.push(`*${w.respelling}*`);
    if (w.register) metaParts.push(w.register);
    metaParts.push(w.status);
    if (w.lookupCount > 1) metaParts.push(`looked up ${w.lookupCount}×`);
    if (w.tags.length > 0) metaParts.push(w.tags.map((t) => `#${t}`).join(" "));
    lines.push(`_${metaParts.join(" · ")}_`, "");

    lines.push(w.meaning, "");
    if (w.secondLangNote) lines.push(`> ${w.secondLangNote}`, "");
    if (w.contextSentence) {
      const source = w.sourceTitle ? ` — ${w.sourceTitle}` : "";
      lines.push(`**Context:** “${w.contextSentence}”${source}`, "");
    }
    if (w.examples.length > 0) {
      lines.push("**Examples:**");
      for (const ex of w.examples) lines.push(`- ${ex}`);
      lines.push("");
    }
    if (w.contrast) lines.push(`**Compare:** ${w.contrast}`, "");
    if (w.collocations.length > 0) lines.push(`**Patterns:** ${w.collocations.join(", ")}`, "");
    if (w.note) lines.push(`**Personal note:**\n${w.note}`, "");
    lines.push("---", "");
  }

  return lines.join("\n");
}
