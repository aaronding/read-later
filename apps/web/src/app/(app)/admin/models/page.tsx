import type { Metadata } from "next";
import Link from "next/link";
import { AdminModelsPanel } from "@/components/admin-models-panel";
import { getDb } from "@/db";
import { getCurrentUser, isAdmin, requireAdmin } from "@/lib/auth";
import {
  getDefaultFeaturesByModel,
  getModelDefaults,
  getModelHistory,
  getUserSelectionCounts,
  listCatalogModels,
} from "@/lib/model-catalog";

export async function generateMetadata(): Promise<Metadata> {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user)) return {};
  return { title: "AI models" };
}

/** Manage AI models, visibility tiers, category defaults, replacements, and history. */
export default async function AdminModelsPage() {
  await requireAdmin("/admin/models");
  const db = getDb();
  const [models, defaults, defaultFeaturesByModel, selectionCounts, history] = await Promise.all([
    listCatalogModels(db),
    getModelDefaults(db),
    getDefaultFeaturesByModel(db),
    getUserSelectionCounts(db),
    getModelHistory(db),
  ]);

  return (
    <div className="usage">
      <nav className="admin-tabs" aria-label="Admin sections">
        <Link href="/admin/usage">Usage</Link>
        <Link href="/admin/models" className="active" aria-current="page">
          AI models
        </Link>
        <Link href="/admin/feedback">Feedback</Link>
      </nav>
      <AdminModelsPanel
        models={models}
        defaults={defaults}
        defaultFeaturesByModel={defaultFeaturesByModel}
        selectionCounts={selectionCounts}
        history={history}
      />
    </div>
  );
}
