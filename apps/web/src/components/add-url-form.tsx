"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { saveUrlAction, type SaveUrlState } from "@/app/actions";
import { parseReadView, readHref } from "@/lib/reader-origin";
import { PlusIcon } from "./icons";

export function AddUrlForm({ onSaved }: { onSaved?: () => void } = {}) {
  const [state, action, pending] = useActionState<SaveUrlState, FormData>(saveUrlAction, { ok: true, message: "" });
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const inlineInput = useRef<HTMLInputElement>(null);
  const mobileInput = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const t = useTranslations("Library");
  const tCommon = useTranslations("Common");

  useEffect(() => {
    setSlot(document.getElementById("tabs-action-slot"));
  }, []);

  useEffect(() => {
    if (open) {
      mobileInput.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (state.ok && state.message) {
      if (inlineInput.current) inlineInput.current.value = "";
      if (mobileInput.current) mobileInput.current.value = "";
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

  const tabsControls = slot
    ? createPortal(
        <>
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
              autoCapitalize="off"
              spellCheck={false}
              placeholder={t("pasteLinkToSave")}
              required
              autoComplete="off"
            />
            <button type="submit" className="button primary" disabled={pending}>
              {pending ? tCommon("saving") : tCommon("save")}
            </button>
          </form>
          <button
            type="button"
            className={`button small tinted tabs-action tabs-mobile-toggle${open ? " active" : ""}`}
            aria-expanded={open}
            aria-controls="add-url-panel"
            onClick={() => setOpen((v) => !v)}
          >
            <PlusIcon size={14} />
            <span>{tCommon("save")}</span>
          </button>
        </>,
        slot,
      )
    : null;

  return (
    <>
      {tabsControls}
      {open && (
        <form
          id="add-url-panel"
          action={action}
          className="sticky-capture capture-panel"
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
          }}
        >
          <div className="add-url">
            <label htmlFor="add-url" className="visually-hidden">
              {t("pasteLinkToSave")}
            </label>
            <input
              ref={mobileInput}
              id="add-url"
              name="url"
              type="text"
              inputMode="url"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={t("pasteLinkToSave")}
              required
              autoComplete="off"
            />
            <button type="submit" className="button primary" disabled={pending}>
              {pending ? tCommon("saving") : tCommon("save")}
            </button>
            <button
              type="button"
              className="button ghost small capture-cancel"
              onClick={() => setOpen(false)}
              aria-label="Cancel"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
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
