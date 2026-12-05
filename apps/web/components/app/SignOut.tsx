"use client";

import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { browserClient } from "@/lib/supabase-browser";

export function SignOut() {
  const { t } = useTranslation("common");
  const router = useRouter();
  return (
    <button type="button" className="rounded-md px-2 py-1 text-sm text-ink-600 hover:bg-ink-100"
      onClick={async () => {
        await browserClient().auth.signOut();
        router.push("/login");
        router.refresh();
      }}>
      {t("sign_out")}
    </button>
  );
}
