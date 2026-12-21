import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { isUsagePeriod } from "@/lib/usage";

export default async function UsageRedirectPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  await requireAdmin("/admin/usage");
  const { period } = await searchParams;
  const suffix = isUsagePeriod(period) ? `&period=${period}` : "";
  redirect(`/settings?tab=admin${suffix}`);
}
