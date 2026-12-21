import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";

export default async function FeedbackRedirectPage() {
  await requireAdmin("/admin/feedback");
  redirect("/settings?tab=admin&section=feedback");
}
