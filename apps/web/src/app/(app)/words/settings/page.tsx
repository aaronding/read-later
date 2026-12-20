import { redirect } from "next/navigation";

export default function WordsSettingsRedirectPage() {
  redirect("/settings?tab=words");
}
