import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";

export default async function AdminModelsRedirectPage() {
  await requireAdmin("/admin/models");
  redirect("/settings?tab=admin&section=models");
}
