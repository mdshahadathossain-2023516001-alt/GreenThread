"use client";

import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/ui";
import type { ClientApiError } from "@/lib/api-client";

export function Loading() {
  const { t } = useTranslation("common");
  return <p className="py-6 text-center text-sm text-ink-500" role="status">{t("loading")}</p>;
}

export function LoadError({ error, onRetry }: { error: ClientApiError; onRetry?: () => void }) {
  const { t } = useTranslation("common");
  return (
    <div role="alert" className="rounded-lg border border-alert-100 bg-alert-50 p-3 text-sm text-alert-700">
      {t("load_failed")}: {error.message}
      {onRetry && <button type="button" onClick={onRetry} className="ml-2 underline">{t("retry")}</button>}
    </div>
  );
}

export { EmptyState };
