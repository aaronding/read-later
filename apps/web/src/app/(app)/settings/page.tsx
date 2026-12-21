import type { Metadata } from "next";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  deleteFolderAction,
  disableInboxAddressAction,
  revokeTokenAction,
  rotateInboxAddressAction,
  updateLocaleAction,
  updateSettingsAction,
} from "@/app/actions";
import { AdminSettingsPanel } from "@/components/admin-settings-panel";
import { type AdminSection } from "@/components/admin-subtabs";
import { ConfirmButton } from "@/components/confirm-button";
import { CopyButton } from "@/components/copy-button";
import { LocalDate } from "@/components/local-date";
import { OfflineSettings } from "@/components/offline-settings";
import { SettingsBackButton } from "@/components/settings-back-button";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { SignOutButton } from "@/components/sign-in-button";
import { SubmitButton } from "@/components/submit-button";
import { TokenForm } from "@/components/token-form";
import { WordbookSettingsView } from "@/components/wordbook-settings-view";
import { getDb } from "@/db";
import { HTML_LANG, LOCALES, LOCALE_NAMES } from "@/i18n/locales";
import { getAllowance, renewalDate, shareValue } from "@/lib/allowance";
import { isAdmin, requireUser } from "@/lib/auth";
import { listFolders } from "@/lib/folders";
import { emailInboxDomain, formatInboxAddress, getActiveInboxAddress } from "@/lib/inbox-address";
import { getSettings, getSettingsView } from "@/lib/settings";
import { listApiTokens } from "@/lib/tokens";
import { isUsagePeriod, type UsagePeriod } from "@/lib/usage";
import { getWordbookSettings } from "@/lib/wordbook";

function parseSettingsTab(raw: string | string[] | undefined, allowAdmin: boolean): SettingsTab {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "read" || value === "words") return value;
  if (allowAdmin && value === "admin") return "admin";
  return "general";
}

function parseAdminSection(raw: string | string[] | undefined): AdminSection {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "models" || value === "feedback") return value;
  return "usage";
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Common");
  return { title: t("settings") };
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; section?: string | string[]; period?: string | string[] }>;
}) {
  const resolvedSearchParams = await searchParams;
  const rawTab = Array.isArray(resolvedSearchParams.tab) ? resolvedSearchParams.tab[0] : resolvedSearchParams.tab;
  const returnTo = rawTab ? `/settings?tab=${encodeURIComponent(rawTab)}` : "/settings";
  const user = await requireUser(returnTo);
  const admin = isAdmin(user);
  const initialTab = parseSettingsTab(resolvedSearchParams.tab, admin);
  const adminSection = parseAdminSection(resolvedSearchParams.section);
  const rawPeriod = Array.isArray(resolvedSearchParams.period) ? resolvedSearchParams.period[0] : resolvedSearchParams.period;
  const usagePeriod: UsagePeriod = isUsagePeriod(rawPeriod) ? rawPeriod : "month";
  const db = getDb();
  const inboxDomain = emailInboxDomain();
  const [settings, modelView, tokens, folders, allowance, inboxAddress, wordbookPrefs] = await Promise.all([
    getSettings(db, user.id),
    getSettingsView(db, user.id, { isAdmin: admin }),
    listApiTokens(db, user.id),
    listFolders(db, user.id),
    getAllowance(db, user.id),
    inboxDomain ? getActiveInboxAddress(db, user.id) : Promise.resolve(null),
    getWordbookSettings(db, user.id),
  ]);
  const fullInboxAddress = inboxAddress ? formatInboxAddress(inboxAddress.localPart, inboxDomain) : null;
  const [t, tCommon, format] = await Promise.all([
    getTranslations("Settings"),
    getTranslations("Common"),
    getFormatter(),
  ]);

  const unavailableFeatures = new Set(modelView.unavailableCategories.map((c) => c.feature));
  const readUnavailable = modelView.unavailableCategories.filter((c) => c.feature !== "wordbook");
  const wordbookUnavailable = modelView.unavailableCategories.filter((c) => c.feature === "wordbook");

  const selectValueFor = (saved: string | null, feature: "summary" | "translation" | "qa" | "wordbook" | "youtube") =>
    !saved || unavailableFeatures.has(feature) ? "default" : saved;

  const readModelsFormKey = [
    modelView.selected.defaultModel ?? "default",
    modelView.selected.translationModel ?? "default",
    modelView.selected.qaModel ?? "default",
    modelView.selected.youtubeModel ?? "default",
  ].join(":");
  const wordbookModelFormKey = modelView.selected.wordbookModel ?? "default";

  const generalPanel = (
    <>
      <section className="card" aria-labelledby="language-heading">
        <h2 id="language-heading">{t("languageHeading")}</h2>
        {/* Keyed by the saved choice so the form remounts showing it after a
            save; React resets it to the choice it first showed otherwise. */}
        <form key={settings.locale ?? "auto"} action={updateLocaleAction}>
          <div className="field">
            <label htmlFor="locale">{t("languageLabel")}</label>
            <select id="locale" name="locale" defaultValue={settings.locale ?? "auto"}>
              <option value="auto">{t("languageAutomatic")}</option>
              {LOCALES.map((locale) => (
                <option key={locale} value={locale} lang={HTML_LANG[locale]}>
                  {LOCALE_NAMES[locale]}
                </option>
              ))}
            </select>
            <p className="muted small">{t("languageHelp")}</p>
          </div>
          <SubmitButton className="button primary" pendingText={tCommon("saving")}>
            {tCommon("save")}
          </SubmitButton>
        </form>
      </section>

      <section className="card" aria-labelledby="tokens-heading">
        <h2 id="tokens-heading">{t("tokens.heading")}</h2>
        <p className="muted">{t("tokens.intro", { apple: "Apple", firefox: "Firefox", chrome: "Chrome" })}</p>
        <TokenForm />
        {tokens.map((token) => (
          <div key={token.id} className="token-row">
            <div>
              <strong>{token.name}</strong>
              <div className="muted small">
                {token.lastUsedAt
                  ? t.rich("tokens.details", {
                      prefix: token.tokenPrefix,
                      code: (chunks) => <code>{chunks}</code>,
                      created: () => <LocalDate value={token.createdAt} />,
                      lastUsed: () => <LocalDate value={token.lastUsedAt!} />,
                    })
                  : t.rich("tokens.detailsNeverUsed", {
                      prefix: token.tokenPrefix,
                      code: (chunks) => <code>{chunks}</code>,
                      created: () => <LocalDate value={token.createdAt} />,
                    })}
              </div>
            </div>
            <form action={revokeTokenAction}>
              <input type="hidden" name="tokenId" value={token.id} />
              <ConfirmButton className="button small danger" message={t("tokens.revokeConfirm", { name: token.name })}>
                {t("tokens.revoke")}
              </ConfirmButton>
            </form>
          </div>
        ))}
      </section>

      <section className="card" aria-labelledby="devices-heading">
        <h2 id="devices-heading">{t("devices.heading")}</h2>
        <p className="muted">{t("devices.intro")}</p>
        <ul>
          <li>
            <Link href="/help/firefox">{t("devices.firefox", { firefox: "Firefox" })}</Link>
          </li>
          <li>
            <Link href="/help/chrome">{t("devices.chrome", { chrome: "Chrome" })}</Link>
          </li>
          <li>
            <Link href="/help/safari">{t("devices.safari", { safari: "Safari", iphone: "iPhone", ipad: "iPad", mac: "Mac" })}</Link>
          </li>
          <li>
            <Link href="/help/android">{t("devices.android", { android: "Android" })}</Link>
          </li>
        </ul>
      </section>

      <section className="card" aria-labelledby="account-heading">
        <h2 id="account-heading">{t("account.heading")}</h2>
        <p>{t.rich("account.signedInAs", { email: user.email, strong: (chunks) => <strong>{chunks}</strong> })}</p>
        <SignOutButton />
      </section>
    </>
  );

  const readPanel = (
    <>
      <section className="card" aria-labelledby="ai-models-heading">
        <h2 id="ai-models-heading">{t("summaries.heading")}</h2>
        {/* The share only: what the answers cost is the owner's to know. */}
        {allowance.limitUsd !== null && (
          <div className="allowance">
            <p>{t("summaries.allowance", { share: shareValue(allowance), date: renewalDate(format, allowance) })}</p>
            <progress max={100} value={Math.min(100, allowance.share * 100)} />
            <p className="muted small">{t("summaries.allowanceModels")}</p>
          </div>
        )}
        {readUnavailable.length > 0 && (
          <p className="muted small" role="status">
            {t("summaries.unavailableNotice", {
              models: readUnavailable.map((item) => item.modelId).join(", "),
            })}
          </p>
        )}
        {/* Keyed by the saved settings, as the language form is. */}
        <form key={readModelsFormKey} action={updateSettingsAction}>
          <div className="field">
            <label htmlFor="defaultModel">{t("summaries.defaultModel")}</label>
            <select
              id="defaultModel"
              name="defaultModel"
              defaultValue={selectValueFor(modelView.selected.defaultModel, "summary")}
            >
              <option value="default">{t("summaries.defaultOption", { model: modelView.defaultLabels.summary })}</option>
              {modelView.selectableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="translationModel">{t("summaries.translationModel")}</label>
            <select
              id="translationModel"
              name="translationModel"
              defaultValue={selectValueFor(modelView.selected.translationModel, "translation")}
            >
              <option value="default">
                {t("summaries.defaultOption", { model: modelView.defaultLabels.translation })}
              </option>
              {modelView.selectableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="qaModel">{t("summaries.qaModel")}</label>
            <select
              id="qaModel"
              name="qaModel"
              defaultValue={selectValueFor(modelView.selected.qaModel, "qa")}
            >
              <option value="default">{t("summaries.defaultOption", { model: modelView.defaultLabels.qa })}</option>
              {modelView.selectableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="youtubeModel">{t("summaries.youtubeModel")}</label>
            <select
              id="youtubeModel"
              name="youtubeModel"
              defaultValue={selectValueFor(modelView.selected.youtubeModel, "youtube")}
            >
              <option value="default">
                {t("summaries.defaultOption", { model: modelView.defaultLabels.youtube })}
              </option>
              {modelView.selectableVideoModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          </div>
          <SubmitButton className="button primary" pendingText={tCommon("saving")}>
            {tCommon("save")}
          </SubmitButton>
        </form>
      </section>

      {inboxDomain && (
        <section className="card" aria-labelledby="newsletter-heading">
          <h2 id="newsletter-heading">{t("newsletter.heading")}</h2>
          <p className="muted">{t("newsletter.intro")}</p>
          {fullInboxAddress ? (
            <>
              <div className="token-row">
                <code>{fullInboxAddress}</code>
                <CopyButton text={fullInboxAddress} />
              </div>
              <p className="muted small">{t("newsletter.hint")}</p>
              <div className="card-actions">
                <form action={rotateInboxAddressAction} className="inline-form">
                  <ConfirmButton className="button small" message={t("newsletter.regenerateConfirm")}>
                    {t("newsletter.regenerate")}
                  </ConfirmButton>
                </form>
                <form action={disableInboxAddressAction} className="inline-form">
                  <ConfirmButton className="button small danger" message={t("newsletter.disableConfirm")}>
                    {t("newsletter.disable")}
                  </ConfirmButton>
                </form>
              </div>
            </>
          ) : (
            <form action={rotateInboxAddressAction}>
              <SubmitButton className="button primary" pendingText={t("newsletter.creating")}>
                {t("newsletter.create")}
              </SubmitButton>
            </form>
          )}
        </section>
      )}

      <section className="card" aria-labelledby="folders-heading">
        <h2 id="folders-heading">{t("folders.heading")}</h2>
        {folders.length === 0 ? (
          <p className="muted">{t("folders.empty")}</p>
        ) : (
          folders.map((folder) => (
            <div key={folder.id} className="token-row">
              <span>
                <strong>{folder.name}</strong>{" "}
                <span className="muted small">{t("folders.articleCount", { count: folder.count })}</span>
              </span>
              <form action={deleteFolderAction}>
                <input type="hidden" name="folderId" value={folder.id} />
                <ConfirmButton className="button small" message={t("folders.deleteConfirm", { name: folder.name })}>
                  {tCommon("delete")}
                </ConfirmButton>
              </form>
            </div>
          ))
        )}
      </section>

      <OfflineSettings />

      <section className="card" aria-labelledby="export-heading">
        <h2 id="export-heading">{t("export.heading")}</h2>
        <p className="muted">{t("export.intro")}</p>
        <div className="card-actions">
          <a className="button" href="/api/export?format=json" download>
            {t("export.download", { format: "JSON" })}
          </a>
          <a className="button" href="/api/export?format=markdown" download>
            {t("export.download", { format: "Markdown" })}
          </a>
        </div>
      </section>
    </>
  );

  const wordbookAiModelSection = (
    <section className="card" aria-labelledby="wordbook-model-heading">
      <h2 id="wordbook-model-heading">{t("summaries.wordbookHeading")}</h2>
      {wordbookUnavailable.length > 0 && (
        <p className="muted small" role="status">
          {t("summaries.unavailableNotice", {
            models: wordbookUnavailable.map((item) => item.modelId).join(", "),
          })}
        </p>
      )}
      <form key={wordbookModelFormKey} action={updateSettingsAction}>
        <div className="field">
          <label htmlFor="wordbookModel">{t("summaries.wordbookModel")}</label>
          <select
            id="wordbookModel"
            name="wordbookModel"
            defaultValue={selectValueFor(modelView.selected.wordbookModel, "wordbook")}
          >
            <option value="default">
              {t("summaries.defaultOption", { model: modelView.defaultLabels.wordbook })}
            </option>
            {modelView.selectableModels.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}
              </option>
            ))}
          </select>
        </div>
        <SubmitButton className="button primary" pendingText={tCommon("saving")}>
          {tCommon("save")}
        </SubmitButton>
      </form>
    </section>
  );

  const wordsPanel = <WordbookSettingsView initialPrefs={wordbookPrefs} aiModelSection={wordbookAiModelSection} />;

  return (
    <div className="settings">
      <div className="page-title">
        <h1>{tCommon("settings")}</h1>
        <SettingsBackButton />
      </div>
      <SettingsTabs
        initialTab={initialTab}
        labels={{
          nav: t("tabs.label"),
          general: t("tabs.general"),
          read: t("tabs.read"),
          words: t("tabs.words"),
          admin: admin ? tCommon("admin") : undefined,
        }}
        general={generalPanel}
        read={readPanel}
        words={wordsPanel}
        admin={admin ? <AdminSettingsPanel initialSection={adminSection} period={usagePeriod} /> : undefined}
      />
    </div>
  );
}
