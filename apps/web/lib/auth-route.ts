import "server-only";
import type { AuthError } from "@supabase/supabase-js";
import { authMessage } from "./auth-rules";
import { ApiError, errorResponse, json } from "./http";
import { foreignOrigin } from "./origin";
import { siteUrl } from "./site-url";

/** For /api/v1/auth, used before anyone is signed in: same-site JSON only, the usual error format. */
export function authRoute(handler: (body: unknown) => Promise<unknown>) {
  return async (req: Request): Promise<Response> => {
    try {
      if (foreignOrigin(req.headers, siteUrl())) throw new ApiError(403, "bad_origin", "this request came from another site");
      return json(await handler(await req.json().catch(() => null)));
    } catch (e) {
      return errorResponse(e);
    }
  };
}

type Result<T> = { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };

/** The checked values, or a 422 naming each field with the keys of its messages. */
export function checked<T>(r: Result<T>): T {
  if (r.success) return r.data;
  const fields: Record<string, string[]> = {};
  for (const i of r.error.issues) (fields[String(i.path[0] ?? "body")] ??= []).push(i.message);
  throw new ApiError(422, "fields", "some fields need attention", fields);
}

/** Supabase's refusal as the key of its message. A code we do not know is logged. */
export function refused(e: AuthError, where: string): ApiError {
  const m = authMessage(e);
  if (m === "generic") console.error(`auth ${where}: unknown error code "${e.code ?? e.name}" (status ${e.status ?? 0})`);
  return new ApiError(e.status && e.status >= 400 ? e.status : 502, m, "Supabase Auth refused this request");
}
