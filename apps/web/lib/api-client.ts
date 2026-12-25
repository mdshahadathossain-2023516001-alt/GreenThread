"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export class ClientApiError extends Error {
  status: number;
  code: string;
  /** Finds the cause in the server log. */
  reference: string;
  constructor(status: number, code: string, message: string, reference = "") {
    super(message);
    this.status = status;
    this.code = code;
    this.reference = reference;
  }
}

/** An answer that is not ours (a proxy or the host): the status is all there is to go by. */
const STATUS_CODES: Record<number, string> = { 401: "unauthorized", 403: "forbidden", 404: "not_found", 413: "too_large", 429: "rate_limited", 504: "timeout" };

export function clientError(status: number, body: unknown): ClientApiError {
  const e = (body as { error?: { code?: string; message?: string; details?: { reference?: unknown } } } | null)?.error;
  if (e?.code) return new ClientApiError(status, e.code, e.message ?? "", String(e.details?.reference ?? ""));
  return new ClientApiError(status, STATUS_CODES[status] ?? (status >= 500 ? "server_down" : "http_error"), "");
}

/** Faults of ours and answers without a message: always the translated text. */
const TRANSLATED = new Set(["offline", "internal", "timeout", "service_unreachable", "database_busy", "database_outdated",
  "database_unavailable", "database_error", "core_failed", "core_error", "core_unavailable", "assistant_failed", "misconfigured",
  "signing_failed", "signing_unavailable", "storage_failed", "server_down", "http_error"]);
/** Codes whose server message holds the actual reason, so other languages show it as well. */
const WITH_DETAIL = new Set(["check_failed", "rejected", "forbidden", "validation_failed", "conflict", "invalid_value", "invalid_mapping",
  "invalid_csv", "invalid_file", "invalid_request", "cannot_load", "publish_failed", "error"]);

export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init }).catch((e: unknown) => {
    if (e instanceof DOMException) throw e;   // cancelled by the page
    throw new ClientApiError(0, "offline", "offline");
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw clientError(res.status, data);
  }
  return data as T;
}

export function send<T = unknown>(path: string, method: "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown) {
  return api<T>(path, {
    method,
    headers: body instanceof FormData || body === undefined ? undefined : { "content-type": "application/json" },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Load JSON from an /api/v1 route; `reload` refetches. `path` null = do nothing. */
export function useApi<T>(path: string | null) {
  const [state, setState] = useState<{ data: T | null; error: ClientApiError | null; loading: boolean }>({
    data: null, error: null, loading: Boolean(path),
  });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    api<T>(path)
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((error: ClientApiError) => live && setState({ data: null, error, loading: false }));
    return () => {
      live = false;
    };
  }, [path, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { ...state, reload };
}

/** Error text for the viewer: in English the server's specific message; in other languages
 *  the translated message for the error code, with the server's English reason where it says more. */
export function useErrorText() {
  const { t, i18n } = useTranslation("common");
  return (e: unknown): string => {
    const err = e instanceof ClientApiError ? e : null;
    // the browser's own words for a lost connection
    if (!err) return t(/fetch|network|load failed/i.test((e as Error)?.message ?? "") ? "errors.offline" : "errors.page_fault");
    const english = i18n.language === "en" && err.message;
    if (english && !TRANSLATED.has(err.code)) return err.message;
    const text = t(`errors.${err.code}`, { status: err.status, defaultValue: t("errors.http_error", { status: err.status }) });
    if (err.reference) return `${text} ${t("errors.reference", { reference: err.reference })}`;
    return err.message && WITH_DETAIL.has(err.code) ? `${text} (${err.message})` : text;
  };
}
