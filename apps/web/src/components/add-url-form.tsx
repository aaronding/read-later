"use client";

import { useTranslations } from "next-intl";
import { usePathname, useSearchParams } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { saveUrlAction, type SaveUrlState } from "@/app/actions";
import { parseReadView, readHref } from "@/lib/reader-origin";
import { PlusIcon, SpinnerIcon } from "./icons";

export function AddUrlForm({ onSaved }: { onSaved?: () => void } = {}) {
  const [state, action, pending] = useActionState<SaveUrlState, FormData>(saveUrlAction, { ok: true, message: "" });
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const inlineInput = useRef<HTMLInputElement>(null);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const t = useTranslations("Library");
  const tCommon = useTranslations("Common");

  useEffect(() => {
    setSlot(document.getElementById("tabs-action-slot"));
  }, []);

  useEffect(() => {
    if (state.ok && state.message) {
      if (inlineInput.current) {
        inlineInput.current.value = "";
        inlineInput.current.blur();
      }
      if (searchParams.get("q")) {
        window.history.replaceState(
          null,
          "",
          pathname === "/read" ? readHref(parseReadView(searchParams.get("view"))) : pathname,
        );
      }
      onSaved?.();
    }
  }, [state, pathname, searchParams, onSaved]);

  const label = pending ? tCommon("saving") : tCommon("save");

  const tabsControls = slot
    ? createPortal(
        <form action={action} className="tabs-inline-form">
          <label htmlFor="add-url-inline" className="visually-hidden">
            {t("pasteLinkToSave")}
          </label>
          <input
            ref={inlineInput}
            id="add-url-inline"
            name="url"
            type="text"
            inputMode="url"
            enterKeyHint="go"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={t("pasteLinkToSave")}
            required
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key === "Escape") e.currentTarget.blur();
            }}
          />
          <button type="submit" className="button primary" disabled={pending} aria-label={label} title={label}>
            <span className="tabs-btn-label">{label}</span>
            <span className="tabs-btn-icon" aria-hidden="true">
              {pending ? <SpinnerIcon size={15} /> : <PlusIcon size={16} />}
            </span>
          </button>
        </form>,
        slot,
      )
    : null;

  return (
    <>
      {tabsControls}
      {state.message && (
        <p
          className={`form-message capture-feedback ${state.ok ? "muted" : "status error"}`}
          role="status"
          aria-live="polite"
        >
          {state.message}
        </p>
      )}
    </>
  );
}
