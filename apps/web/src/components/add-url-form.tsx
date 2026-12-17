"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useActionState, useEffect, useRef } from "react";
import { saveUrlAction, type SaveUrlState } from "@/app/actions";

export function AddUrlForm() {
  const [state, action, pending] = useActionState<SaveUrlState, FormData>(saveUrlAction, { ok: true, message: "" });
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const t = useTranslations("Library");
  const tCommon = useTranslations("Common");
  useEffect(() => {
    if (state.ok && state.message) {
      if (input.current) input.current.value = "";
      if (searchParams.get("q")) router.replace(pathname);
    }
  }, [state, pathname, router, searchParams]);
  return (
    <form action={action} className="sticky-capture">
      <div className="add-url">
        <label htmlFor="add-url" className="visually-hidden">
          {t("pasteLinkToSave")}
        </label>
        <input ref={input} id="add-url" name="url" type="text" inputMode="url" autoCapitalize="off" spellCheck={false} placeholder={t("pasteLinkToSave")} required autoComplete="off" />
        <button type="submit" className="button primary" disabled={pending}>
          {pending ? tCommon("saving") : tCommon("save")}
        </button>
      </div>
      <p className={`form-message ${state.ok ? "muted" : "status error"}`} role="status" aria-live="polite">
        {state.message}
      </p>
    </form>
  );
}
