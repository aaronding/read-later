import type { Metadata } from "next";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth";
import { getWordbookSettings } from "@/lib/wordbook";
import { WordbookSettingsView } from "@/components/wordbook-settings-view";

export const metadata: Metadata = {
  title: "Words Settings",
};

export default async function WordsSettingsPage() {
  const user = await requireUser("/words/settings");
  const prefs = await getWordbookSettings(getDb(), user.id);
  return <WordbookSettingsView initialPrefs={prefs} />;
}
