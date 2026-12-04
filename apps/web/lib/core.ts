// Calls to the FastAPI core service (ingestion + ML). The route authorizes the
// user first; the core service trusts requests carrying X-Core-Key.
import { ApiError } from "./http";

export async function callCore(path: string, init: { json?: unknown; form?: FormData; timeoutMs?: number }) {
  const base = process.env.CORE_URL;
  const key = process.env.CORE_API_KEY;
  if (!base || !key) throw new ApiError(503, "core_unavailable", "the ingestion service is not configured");
  const headers: Record<string, string> = { "x-core-key": key };
  let bodyInit: BodyInit | undefined;
  if (init.form) bodyInit = init.form;
  else if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    bodyInit = JSON.stringify(init.json);
  }
  let res: Response;
  try {
    res = await fetch(new URL(path, base), {
      method: "POST",
      headers,
      body: bodyInit,
      signal: AbortSignal.timeout(init.timeoutMs ?? 120_000),
    });
  } catch {
    throw new ApiError(503, "core_unavailable", "the ingestion service did not respond");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    const status = res.status >= 500 ? 502 : res.status;
    throw new ApiError(status, err?.code ?? "core_error", err?.message ?? `ingestion service returned ${res.status}`);
  }
  return data as Record<string, unknown>;
}

/** Raw call that forwards the user's access token (assistant endpoints check it). */
export async function coreFetch(path: string, init: { body: BodyInit; contentType?: string; userToken: string; timeoutMs?: number }) {
  const base = process.env.CORE_URL;
  const key = process.env.CORE_API_KEY;
  if (!base || !key) throw new ApiError(503, "core_unavailable", "the assistant service is not configured");
  const headers: Record<string, string> = { "x-core-key": key, authorization: `Bearer ${init.userToken}` };
  if (init.contentType) headers["content-type"] = init.contentType;
  try {
    return await fetch(new URL(path, base), {
      method: "POST",
      headers,
      body: init.body,
      signal: AbortSignal.timeout(init.timeoutMs ?? 180_000),
    });
  } catch {
    throw new ApiError(503, "core_unavailable", "the assistant service did not respond");
  }
}

export async function coreError(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  return new ApiError(res.status >= 500 && res.status !== 503 ? 502 : res.status, data?.error?.code ?? "core_error",
    data?.error?.message ?? `service returned ${res.status}`);
}
