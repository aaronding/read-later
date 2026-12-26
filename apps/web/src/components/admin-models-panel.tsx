"use client";

import { useEffect, useState, useTransition } from "react";
import {
  checkProvidersAction,
  fetchVendorModelsAction,
  replaceModelAction,
  saveModelDefaultsAction,
  updateModelMetadataAction,
  updateModelVisibilityAction,
} from "@/app/actions";
import { PROVIDER_LABELS, type ModelProvider } from "@/config/models";
import type { AiFeature, AiModel, AiModelHistoryRow, ModelVisibility } from "@/db/schema";
import type { FeatureSelectionCounts, ModelDefaults, ProviderHealthResult } from "@/lib/model-catalog";
import { formatReleaseDate, sortCatalogModels, type ModelSortKey } from "@/lib/model-sort";

interface Props {
  models: AiModel[];
  defaults: ModelDefaults;
  defaultFeaturesByModel: Record<string, AiFeature[]>;
  selectionCounts: Record<string, FeatureSelectionCounts>;
  history: AiModelHistoryRow[];
}

type TabKey = "catalog" | "defaults" | "history";
type FilterKey = "all" | ModelVisibility;

const SORT_OPTIONS: Array<{ value: ModelSortKey; label: string }> = [
  { value: "release_desc_price_asc", label: "Sort: Newest, lowest price" },
  { value: "release_asc", label: "Sort: Oldest first" },
  { value: "price_asc", label: "Sort: Lowest price" },
  { value: "price_desc", label: "Sort: Highest price" },
  { value: "name_asc", label: "Sort: Name (A–Z)" },
  { value: "visibility", label: "Sort: Visibility" },
];

const FEATURE_META: Array<{ key: AiFeature; label: string; help: string; videoOnly?: boolean }> = [
  { key: "summary", label: "Summaries", help: "Main article summary model." },
  { key: "translation", label: "Summary translations", help: "Translating summaries into other languages." },
  { key: "qa", label: "Ask this article", help: "Fast Q&A answers in the reader." },
  { key: "wordbook", label: "Wordbook", help: "Definitions, glosses, and examples." },
  { key: "youtube", label: "YouTube transcripts (Gemini only)", help: "Requires native video support.", videoOnly: true },
];

const EMPTY_COUNTS: FeatureSelectionCounts = {
  summary: 0,
  translation: 0,
  qa: 0,
  wordbook: 0,
  youtube: 0,
  totalUsers: 0,
};

function providerLabel(provider: string): string {
  if (provider === "anthropic" || provider === "google") {
    return PROVIDER_LABELS[provider as ModelProvider];
  }
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

export function AdminModelsPanel({ models, defaults, defaultFeaturesByModel, selectionCounts, history }: Props) {
  const [tab, setTab] = useState<TabKey>("catalog");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<ModelSortKey>("release_desc_price_asc");
  const [showUnpriced, setShowUnpriced] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [health, setHealth] = useState<ProviderHealthResult[] | null>(null);
  const [pending, startTransition] = useTransition();

  // Defaults form state
  const [draftDefaults, setDraftDefaults] = useState<ModelDefaults>(defaults);
  useEffect(() => {
    setDraftDefaults(defaults);
  }, [defaults]);

  // Edit metadata modal state
  const [editing, setEditing] = useState<AiModel | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editShortLabel, setEditShortLabel] = useState("");
  const [editReleasedAt, setEditReleasedAt] = useState("");
  const [editInputPrice, setEditInputPrice] = useState("");
  const [editOutputPrice, setEditOutputPrice] = useState("");
  const [editVideo, setEditVideo] = useState(false);
  const [editFallback, setEditFallback] = useState(false);

  // Bulk replace modal state
  const [replacing, setReplacing] = useState<AiModel | null>(null);
  const [replaceTarget, setReplaceTarget] = useState("__default__");
  const [replaceQueuedJobs, setReplaceQueuedJobs] = useState(true);

  const providers = Array.from(new Set(models.map((m) => m.provider))).sort((a, b) => a.localeCompare(b));
  const isUnpriced = (m: AiModel) => m.inputPriceUsd == null || m.outputPriceUsd == null;
  const filteredByProvider = providerFilter === "all" ? models : models.filter((m) => m.provider === providerFilter);
  const filteredByVisibility =
    filter === "all" ? filteredByProvider : filteredByProvider.filter((m) => m.visibility === filter);
  const hiddenUnpricedCount = showUnpriced ? 0 : filteredByVisibility.filter(isUnpriced).length;
  const visibleModels = sortCatalogModels(
    showUnpriced ? filteredByVisibility : filteredByVisibility.filter((m) => !isUnpriced(m)),
    sortBy,
  );
  const publicModels = models.filter((m) => m.visibility === "public" && m.available);

  const counts = {
    public: filteredByProvider.filter((m) => m.visibility === "public").length,
    admin: filteredByProvider.filter((m) => m.visibility === "admin").length,
    discovered: filteredByProvider.filter((m) => m.visibility === "discovered").length,
    retired: filteredByProvider.filter((m) => m.visibility === "retired").length,
  };

  function handleFetch() {
    setNotice(null);
    startTransition(async () => {
      const res = await fetchVendorModelsAction();
      setNotice(res);
    });
  }

  function handleCheckHealth() {
    setNotice(null);
    startTransition(async () => {
      const res = await checkProvidersAction();
      setHealth(res);
    });
  }

  function handleVisibility(modelId: string, visibility: string) {
    setNotice(null);
    startTransition(async () => {
      const res = await updateModelVisibilityAction(modelId, visibility);
      setNotice(res);
    });
  }

  function openEdit(model: AiModel) {
    setEditing(model);
    setEditLabel(model.label);
    setEditShortLabel(model.shortLabel);
    setEditReleasedAt(formatReleaseDate(model.releasedAt) ?? "");
    setEditInputPrice(model.inputPriceUsd != null ? String(model.inputPriceUsd) : "");
    setEditOutputPrice(model.outputPriceUsd != null ? String(model.outputPriceUsd) : "");
    setEditVideo(model.supportsVideo);
    setEditFallback(model.serverFallback);
  }

  function handleSaveEdit() {
    if (!editing) return;
    setNotice(null);
    startTransition(async () => {
      const res = await updateModelMetadataAction(editing.id, {
        label: editLabel,
        shortLabel: editShortLabel,
        releasedAt: editReleasedAt.trim() === "" ? null : editReleasedAt.trim(),
        inputPriceUsd: editInputPrice.trim() === "" ? null : Number(editInputPrice),
        outputPriceUsd: editOutputPrice.trim() === "" ? null : Number(editOutputPrice),
        supportsVideo: editVideo,
        serverFallback: editFallback,
      });
      setNotice(res);
      if (res.ok) setEditing(null);
    });
  }

  function openReplace(model: AiModel) {
    setReplacing(model);
    setReplaceTarget("__default__");
    setReplaceQueuedJobs(true);
  }

  function handleConfirmReplace() {
    if (!replacing) return;
    setNotice(null);
    startTransition(async () => {
      const res = await replaceModelAction({
        fromModelId: replacing.id,
        toModelId: replaceTarget === "__default__" ? null : replaceTarget,
        updateQueuedJobs: replaceQueuedJobs,
      });
      setNotice(res);
      if (res.ok) setReplacing(null);
    });
  }

  function handleSaveDefaults() {
    setNotice(null);
    startTransition(async () => {
      const res = await saveModelDefaultsAction(draftDefaults);
      setNotice(res);
    });
  }

  return (
    <div className="admin-models">
      <div className="admin-models-toolbar">
        <nav className="usage-periods" aria-label="AI models sections">
          <button type="button" className={tab === "catalog" ? "active" : undefined} onClick={() => setTab("catalog")}>
            Catalog &amp; visibility
          </button>
          <button type="button" className={tab === "defaults" ? "active" : undefined} onClick={() => setTab("defaults")}>
            Category defaults
          </button>
          <button type="button" className={tab === "history" ? "active" : undefined} onClick={() => setTab("history")}>
            History ({history.length})
          </button>
        </nav>
        <div className="admin-models-row-actions">
          <button type="button" className="button small" disabled={pending} onClick={handleCheckHealth}>
            {pending ? "Working..." : "Check API keys"}
          </button>
          <button type="button" className="button primary small" disabled={pending} onClick={handleFetch}>
            {pending ? "Working..." : "Fetch from vendors"}
          </button>
        </div>
      </div>

      {health && (
        <div className="admin-models-stats" role="status">
          {health.map((item) => (
            <div key={item.provider} className="card">
              <div className="admin-models-name">
                <strong>{item.provider === "anthropic" ? "Anthropic" : "Google"}</strong>
                {!item.configured ? (
                  <span className="admin-badge">Not configured</span>
                ) : item.ok ? (
                  <span className="admin-badge default">OK · {item.latencyMs}ms</span>
                ) : item.outOfCredit ? (
                  <span className="admin-badge warn">Out of credit</span>
                ) : (
                  <span className="admin-badge warn">Error{item.status ? ` ${item.status}` : ""}</span>
                )}
              </div>
              {item.modelId && (
                <div className="muted small">
                  Pinged <code>{item.modelId}</code>
                </div>
              )}
              {item.error && <div className="muted small">{item.error}</div>}
            </div>
          ))}
        </div>
      )}

      {notice && (
        <div className={`card admin-models-notice ${notice.ok ? "ok" : "error"}`} role="status">
          <span>{notice.message}</span>
          <button type="button" className="button ghost small" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      {tab === "catalog" && (
        <div className="admin-models-section">
          <div className="admin-models-stats">
            <div className="card">
              <div className="muted small">Public (all users)</div>
              <strong>{counts.public}</strong>
            </div>
            <div className="card">
              <div className="muted small">Admin only</div>
              <strong>{counts.admin}</strong>
            </div>
            <div className="card">
              <div className="muted small">Discovered</div>
              <strong>{counts.discovered}</strong>
            </div>
            <div className="card">
              <div className="muted small">Retired</div>
              <strong>{counts.retired}</strong>
            </div>
          </div>

          <div className="admin-models-controls">
            <div className="admin-models-filters" role="group" aria-label="Filter by visibility">
              {(["all", "public", "admin", "discovered", "retired"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`button small ${filter === key ? "primary" : "ghost"}`}
                  onClick={() => setFilter(key)}
                >
                  {key === "all" ? "All" : key === "admin" ? "Admin only" : key.charAt(0).toUpperCase() + key.slice(1)}
                </button>
              ))}
            </div>
            <div className="admin-models-controls-secondary">
              {providers.length > 1 && (
                <div className="admin-models-filters" role="group" aria-label="Filter by vendor">
                  <button
                    type="button"
                    className={`button small ${providerFilter === "all" ? "primary" : "ghost"}`}
                    onClick={() => setProviderFilter("all")}
                  >
                    All vendors
                  </button>
                  {providers.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      className={`button small ${providerFilter === provider ? "primary" : "ghost"}`}
                      onClick={() => setProviderFilter(provider)}
                    >
                      {providerLabel(provider)}
                    </button>
                  ))}
                </div>
              )}
              <div className="admin-models-controls-right">
                <select
                  aria-label="Sort models"
                  className="admin-models-sort"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as ModelSortKey)}
                >
                  {SORT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <label className="admin-toggle">
                  <input
                    type="checkbox"
                    checked={showUnpriced}
                    onChange={(e) => setShowUnpriced(e.target.checked)}
                  />
                  <span className="admin-toggle-track" aria-hidden="true" />
                  <span className="small">
                    Show unpriced{showUnpriced ? "" : ` (${hiddenUnpricedCount})`}
                  </span>
                </label>
              </div>
            </div>
          </div>

          <div className={`card usage-table admin-models-table${showUnpriced ? " admin-table-scroll" : ""}`}>
            <table>
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Released</th>
                  <th>Capabilities</th>
                  <th>Pricing ($ / 1M)</th>
                  <th>Users</th>
                  <th>Visibility</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleModels.length === 0 && (
                  <tr>
                    <td colSpan={7} className="muted">
                      {hiddenUnpricedCount > 0 ? (
                        <div className="admin-models-row-actions">
                          <span>
                            All {hiddenUnpricedCount} model{hiddenUnpricedCount === 1 ? "" : "s"} in this filter are unpriced.
                          </span>
                          <button type="button" className="button ghost small" onClick={() => setShowUnpriced(true)}>
                            Show unpriced
                          </button>
                        </div>
                      ) : (
                        "No models in this filter yet."
                      )}
                    </td>
                  </tr>
                )}
                {visibleModels.map((model) => {
                  const defFeatures = defaultFeaturesByModel[model.id] ?? [];
                  const sel = selectionCounts[model.id] ?? EMPTY_COUNTS;
                  const released = formatReleaseDate(model.releasedAt);
                  return (
                    <tr key={model.id}>
                      <td>
                        <div className="admin-models-name">
                          <strong>{model.label}</strong>
                          {defFeatures.length > 0 && <span className="admin-badge default">Default</span>}
                          {!model.available && <span className="admin-badge warn">Unavailable</span>}
                        </div>
                        <div className="muted small">
                          {providerLabel(model.provider)} · <code>{model.id}</code>
                        </div>
                      </td>
                      <td>
                        <span className={released ? "admin-models-date" : "muted small"}>{released ?? "—"}</span>
                      </td>
                      <td>
                        <div className="admin-models-badges">
                          {model.supportsVideo && <span className="admin-badge">Video</span>}
                          {model.serverFallback && <span className="admin-badge">Fallback</span>}
                          {!model.supportsVideo && !model.serverFallback && <span className="muted small">Text</span>}
                        </div>
                      </td>
                      <td>
                        {model.inputPriceUsd != null && model.outputPriceUsd != null ? (
                          <span>
                            ${model.inputPriceUsd} / ${model.outputPriceUsd}
                          </span>
                        ) : (
                          <span className="admin-badge warn">Unpriced · max rate</span>
                        )}
                      </td>
                      <td>{sel.totalUsers}</td>
                      <td>
                        <select
                          aria-label={`Visibility for ${model.label}`}
                          className="admin-models-visibility"
                          value={model.visibility}
                          disabled={pending}
                          onChange={(e) => handleVisibility(model.id, e.target.value)}
                        >
                          <option value="discovered">Discovered</option>
                          <option value="admin">Admin only</option>
                          <option value="public">Public</option>
                          <option value="retired">Retired</option>
                        </select>
                      </td>
                      <td>
                        <div className="admin-models-row-actions">
                          <button type="button" className="button ghost small" onClick={() => openEdit(model)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="button ghost small"
                            disabled={sel.totalUsers === 0}
                            onClick={() => openReplace(model)}
                          >
                            Replace
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            Models assigned as a category default cannot be retired or moved to Admin only until you pick a new default.
          </p>
        </div>
      )}

      {tab === "defaults" && (
        <section className="card admin-models-section">
          <h2>Category defaults</h2>
          <div className="admin-defaults-grid">
            {FEATURE_META.map((feature) => {
              const eligible = publicModels.filter((m) => !feature.videoOnly || m.supportsVideo);
              return (
                <div key={feature.key} className="field">
                  <label htmlFor={`default-${feature.key}`}>{feature.label}</label>
                  <select
                    id={`default-${feature.key}`}
                    value={draftDefaults[feature.key]}
                    onChange={(e) => setDraftDefaults((prev) => ({ ...prev, [feature.key]: e.target.value }))}
                  >
                    {eligible.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({providerLabel(m.provider)})
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
          <div>
            <button type="button" className="button primary" disabled={pending} onClick={handleSaveDefaults}>
              Save defaults
            </button>
          </div>
        </section>
      )}

      {tab === "history" && (
        <section className="card">
          <h2>Model history &amp; audit log</h2>
          <p className="muted small">Retired models remain in the catalog so historical usage reports stay readable.</p>
          {history.length === 0 ? (
            <p className="muted small">No catalog changes recorded yet.</p>
          ) : (
            <ul className="admin-history-list">
              {history.map((item) => (
                <li key={item.id}>
                  <div className="admin-history-main">
                    <span className={`admin-badge ${item.eventType}`}>{item.eventType}</span>
                    <span>{item.summary}</span>
                  </div>
                  <div className="muted small">
                    {new Date(item.createdAt).toLocaleString()} {item.actorEmail ? `· ${item.actorEmail}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {editing && (
        <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="edit-model-title">
          <div className="card admin-modal">
            <h3 id="edit-model-title">Edit {editing.label}</h3>
            <p className="muted small">
              <code>{editing.id}</code>
            </p>
            <div className="field">
              <label htmlFor="edit-label">Display label</label>
              <input id="edit-label" value={editLabel} onChange={(e) => setEditLabel(e.target.value)} />
            </div>
            <div className="admin-modal-grid">
              <div className="field">
                <label htmlFor="edit-short-label">Short label</label>
                <input id="edit-short-label" value={editShortLabel} onChange={(e) => setEditShortLabel(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="edit-released-at">Release date</label>
                <input
                  id="edit-released-at"
                  type="date"
                  value={editReleasedAt}
                  onChange={(e) => setEditReleasedAt(e.target.value)}
                />
              </div>
            </div>
            <div className="admin-modal-grid">
              <div className="field">
                <label htmlFor="edit-input-price">Input ($ / 1M)</label>
                <input
                  id="edit-input-price"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Unpriced"
                  value={editInputPrice}
                  onChange={(e) => setEditInputPrice(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="edit-output-price">Output ($ / 1M)</label>
                <input
                  id="edit-output-price"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Unpriced"
                  value={editOutputPrice}
                  onChange={(e) => setEditOutputPrice(e.target.value)}
                />
              </div>
            </div>
            <label className="admin-checkbox">
              <input type="checkbox" checked={editVideo} onChange={(e) => setEditVideo(e.target.checked)} />
              <span>Supports YouTube video (Gemini native video)</span>
            </label>
            <label className="admin-checkbox">
              <input type="checkbox" checked={editFallback} onChange={(e) => setEditFallback(e.target.checked)} />
              <span>Supports server-side refusal fallback</span>
            </label>
            <div className="admin-modal-actions">
              <button type="button" className="button ghost" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button type="button" className="button primary" disabled={pending} onClick={handleSaveEdit}>
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {replacing && (
        <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="replace-model-title">
          <div className="card admin-modal">
            <h3 id="replace-model-title">Replace {replacing.label}</h3>
            <p className="muted small">
              <code>{replacing.id}</code>
            </p>
            <div className="field">
              <label htmlFor="replace-target">Move affected user selections to</label>
              <select id="replace-target" value={replaceTarget} onChange={(e) => setReplaceTarget(e.target.value)}>
                <option value="__default__">Default (recommended — stores null)</option>
                {publicModels
                  .filter((m) => m.id !== replacing.id)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} ({providerLabel(m.provider)})
                    </option>
                  ))}
              </select>
            </div>
            <div className="admin-replace-counts">
              {FEATURE_META.map((feature) => (
                <div key={feature.key}>
                  <span className="muted small">{feature.label.replace(" (Gemini only)", "")}</span>
                  <strong>{(selectionCounts[replacing.id] ?? EMPTY_COUNTS)[feature.key]}</strong>
                </div>
              ))}
            </div>
            <label className="admin-checkbox">
              <input
                type="checkbox"
                checked={replaceQueuedJobs}
                onChange={(e) => setReplaceQueuedJobs(e.target.checked)}
              />
              <span>Also update queued/retrying background jobs using this model</span>
            </label>
            <p className="muted small">
              Historical summaries, translations, Q&amp;A answers, and <code>ai_usage</code> records are never modified.
            </p>
            <div className="admin-modal-actions">
              <button type="button" className="button ghost" onClick={() => setReplacing(null)}>
                Cancel
              </button>
              <button type="button" className="button primary" disabled={pending} onClick={handleConfirmReplace}>
                Replace all
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
