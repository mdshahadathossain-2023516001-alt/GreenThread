import { Publish } from "@greenthread/schema";
import { ApiError } from "@/lib/http";
import { body, loadOrder, requireRole, route } from "@/lib/route";
import { supabaseEnv } from "@/lib/supabase";

// POST /api/v1/orders/{id}/passports/{version}/publish: factory_admin publishes
// a reviewed draft. Signing happens in the sign_passport Edge Function, which
// holds the Ed25519 private key; this route forwards the user's own JWT so the
// function can check their role.
export const POST = route<{ id: string; version: string }>({ write: true }, async ({ supabase, req, params, accessToken }) => {
  const order = await loadOrder(supabase, params.id);
  await requireRole(supabase, order.factory_id, ["factory_admin"]);
  const version = Number(params.version);
  if (!Number.isInteger(version) || version < 1) throw new ApiError(404, "not_found", "passport version not found");
  const b = await body(req, Publish).catch((e) => {
    // an empty body is fine
    if (e instanceof ApiError && e.code === "invalid_json") return { reason: undefined };
    throw e;
  });

  const { url, anonKey } = supabaseEnv();
  let res: Response;
  try {
    res = await fetch(`${url}/functions/v1/sign_passport`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, apikey: anonKey, "content-type": "application/json" },
      body: JSON.stringify({ order_id: order.id, version, reason: b.reason }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ApiError(503, "signing_unavailable", "the signing service did not respond");
  }
  const out = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  if (!res.ok) {
    if (res.status >= 500) console.error("sign_passport", res.status, out?.error);
    // "internal" is the function's word for any fault of its own; before publishing it changes nothing
    const code = out?.error?.code;
    throw new ApiError(res.status >= 500 ? 502 : res.status, code && code !== "internal" ? code : "signing_failed",
      code && code !== "internal" ? out!.error!.message : `the signing service had a fault (error ${res.status}); check whether the passport shows as published, then try again`);
  }
  return out;
});
