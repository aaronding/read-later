export type SecondLangCode = "zh-Hans" | "zh-Hant" | "ja" | "fr" | "es" | "ko";
export type PronunciationAccent = "en-US" | "en-GB";
export type PhoneticFormat = "both" | "ipa" | "respelling" | "off";

export type WordbookPrefs = {
  secondLangEnabled: boolean;
  secondLang: SecondLangCode;
  accent: PronunciationAccent;
  phoneticFormat: PhoneticFormat;
  autoSaveOnDefine: boolean;
};

export const SECOND_LANGUAGES: { code: SecondLangCode; label: string; short: string }[] = [
  { code: "zh-Hans", label: "Chinese (Simplified) · 简体中文", short: "中文" },
  { code: "zh-Hant", label: "Chinese (Traditional) · 繁體中文", short: "繁體中文" },
  { code: "ja", label: "Japanese · 日本語", short: "日本語" },
  { code: "fr", label: "French · Français", short: "Français" },
  { code: "es", label: "Spanish · Español", short: "Español" },
  { code: "ko", label: "Korean · 한국어", short: "한국어" },
];

export const DEFAULT_WORDBOOK_PREFS: WordbookPrefs = {
  secondLangEnabled: true,
  secondLang: "zh-Hans",
  accent: "en-US",
  phoneticFormat: "both",
  autoSaveOnDefine: false,
};

const STORAGE_KEY = "readsooner.wordbook.prefs.v1";

export function loadWordbookPrefs(): WordbookPrefs {
  if (typeof window === "undefined") return DEFAULT_WORDBOOK_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_WORDBOOK_PREFS;
    const parsed = JSON.parse(raw) as Partial<WordbookPrefs>;
    return {
      secondLangEnabled:
        typeof parsed.secondLangEnabled === "boolean"
          ? parsed.secondLangEnabled
          : DEFAULT_WORDBOOK_PREFS.secondLangEnabled,
      secondLang: SECOND_LANGUAGES.some((l) => l.code === parsed.secondLang)
        ? (parsed.secondLang as SecondLangCode)
        : DEFAULT_WORDBOOK_PREFS.secondLang,
      accent: parsed.accent === "en-GB" ? "en-GB" : "en-US",
      phoneticFormat:
        parsed.phoneticFormat === "ipa" ||
        parsed.phoneticFormat === "respelling" ||
        parsed.phoneticFormat === "off" ||
        parsed.phoneticFormat === "both"
          ? parsed.phoneticFormat
          : DEFAULT_WORDBOOK_PREFS.phoneticFormat,
      autoSaveOnDefine:
        typeof parsed.autoSaveOnDefine === "boolean"
          ? parsed.autoSaveOnDefine
          : DEFAULT_WORDBOOK_PREFS.autoSaveOnDefine,
    };
  } catch {
    return DEFAULT_WORDBOOK_PREFS;
  }
}

export function saveWordbookPrefs(prefs: WordbookPrefs) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private mode errors in preview.
  }
}

export function secondLangShortLabel(code: SecondLangCode): string {
  return SECOND_LANGUAGES.find((l) => l.code === code)?.short ?? "中文";
}

export function speakWord(text: string, accent: PronunciationAccent = "en-US") {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = accent;
  window.speechSynthesis.speak(utterance);
}
