"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export type ApiErrorBody = { error: { code: string; message: string } };

export class ClientApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init }).catch((e: unknown) => {
    if (e instanceof DOMException) throw e;   // cancelled by the page
    throw new ClientApiError(0, "offline", "offline");
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (data as ApiErrorBody | null)?.error;
    throw new ClientApiError(res.status, e?.code ?? "error", e?.message ?? res.statusText);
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

/** Error text for the viewer: in English the server's specific message; in other
 *  languages the translated message for the error code (server text is English). */
export function useErrorText() {
  const { t, i18n } = useTranslation("common");
  return (e: unknown): string => {
    const err = e instanceof ClientApiError ? e : null;
    if (i18n.language === "en" && err?.code !== "offline") return err?.message ?? (e as Error)?.message ?? t("errors.generic");
    return t(`errors.${err?.code ?? "generic"}`, { defaultValue: t("errors.generic") });
  };
}
