// Calls to the FastAPI core service (ingestion + ML). The route authorizes the
// user first; the core service trusts requests carrying X-Core-Key.
import { ApiError } from "./http";

const crashed = (status: number) => `the analysis service had a fault while working on this (error ${status})`;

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
  } catch (e) {
    throw unreachable("ingestion", base, init.timeoutMs ?? 120_000, e);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    const status = res.status >= 500 ? 502 : res.status;
    throw new ApiError(status, err?.code ?? "core_error", err?.message ?? crashed(res.status), err?.details);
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
  } catch (e) {
    throw unreachable("assistant", base, init.timeoutMs ?? 180_000, e);
  }
}

/** Says whether the core service timed out or could not be reached (not running, wrong CORE_URL). */
function unreachable(service: string, base: string, timeoutMs: number, e: unknown): ApiError {
  const err = e as { name?: string; cause?: { code?: string } } | null;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    return new ApiError(503, "core_unavailable", `the ${service} service did not respond within ${Math.round(timeoutMs / 1000)} s`);
  }
  const code = err?.cause?.code ? ` (${err.cause.code})` : "";
  return new ApiError(503, "core_unavailable",
    `could not reach the ${service} service at ${base}${code}; is it running, and is CORE_URL right?`);
}

export async function coreError(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
  return new ApiError(res.status >= 500 && res.status !== 503 ? 502 : res.status, data?.error?.code ?? "core_error",
    data?.error?.message ?? crashed(res.status), data?.error?.details);
}
