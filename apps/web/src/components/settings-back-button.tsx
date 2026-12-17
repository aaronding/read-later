"use client";

import { useRouter } from "next/navigation";

export function SettingsBackButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="button small"
      onClick={() => {
        if (typeof window !== "undefined" && window.history.length > 1) {
          router.back();
        } else {
          router.push("/inbox");
        }
      }}
    >
      ← Back
    </button>
  );
}
