// sign_passport: freeze an approved passport, hash it and sign it with
// GreenThread's Ed25519 key, then publish it through publish_passport().
//
// POST { "passport_id": uuid }  or  { "order_id": uuid, "version": n }
//      optional "reason": why an earlier version is being superseded
// Authorization: Bearer <user JWT> of a factory_admin of the order's factory.
//
// Secrets: PASSPORT_SIGNING_KEY (base64url PKCS#8), PASSPORT_KEY_ID,
//          PUBLIC_SITE_URL (for the QR link). SUPABASE_URL,
//          SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { importPrivateKey, signPassport, toBase64Url } from "../_shared/passport.ts";
import { corsHeaders, error, json, requireEnv } from "../_shared/http.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function newSlug(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(12)));   // 16 url-safe chars
}

let signingKey: Promise<CryptoKey> | null = null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return error(405, "method_not_allowed", "use POST");

  try {
    const auth = req.headers.get("Authorization");
    if (!auth?.startsWith("Bearer ")) return error(401, "unauthorized", "sign in required");

    let body: { passport_id?: string; order_id?: string; version?: number; reason?: string };
    try {
      body = await req.json();
    } catch {
      return error(400, "invalid_json", "body must be JSON");
    }

    const url = requireEnv("SUPABASE_URL");
    const userClient = createClient(url, requireEnv("SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false },
    });
    const admin = createClient(url, requireEnv("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

    const { data: userData, error: userErr } = await userClient.auth.getUser(auth.slice(7));
    if (userErr || !userData.user) return error(401, "unauthorized", "invalid session");
    const userId = userData.user.id;

    let q = admin.from("passports").select("*");
    if (body.passport_id && UUID.test(body.passport_id)) {
      q = q.eq("id", body.passport_id);
    } else if (body.order_id && UUID.test(body.order_id) && Number.isInteger(body.version)) {
      q = q.eq("order_id", body.order_id).eq("version", body.version!);
    } else {
      return error(400, "invalid_request", "give passport_id, or order_id and version");
    }
    const { data: draft, error: loadErr } = await q.maybeSingle();
    if (loadErr) throw loadErr;
    if (!draft) return error(404, "not_found", "passport not found");

    // Authorise with the caller's own session (RLS-backed helper), not the service key.
    const { data: isAdmin, error: roleErr } = await userClient.rpc("is_member", {
      fid: draft.factory_id, roles: ["factory_admin"],
    });
    if (roleErr) throw roleErr;
    if (!isAdmin) return error(403, "forbidden", "only a factory_admin can publish passports");
    // plan 3: only a passport approved by a compliance officer is signed
    if (draft.status !== "approved") {
      return error(409, "not_approved", `passport is ${draft.status}; a compliance officer must approve it before it is signed`);
    }

    const keyId = requireEnv("PASSPORT_KEY_ID");
    signingKey ??= importPrivateKey(requireEnv("PASSPORT_SIGNING_KEY"));
    const slug = newSlug();
    const publishedAt = new Date().toISOString();
    const siteUrl = (Deno.env.get("PUBLIC_SITE_URL") ?? "").replace(/\/$/, "");

    // Fixed structure; canonical JSON fixes the key order for hashing.
    const payload = {
      ...draft.payload,
      passport: {
        id: draft.id,
        order_id: draft.order_id,
        factory_id: draft.factory_id,
        version: draft.version,
        key_id: keyId,
        public_slug: slug,
        published_at: publishedAt,
        verify_url: siteUrl ? `${siteUrl}/p/${slug}` : `/p/${slug}`,
        public_key_url: siteUrl ? `${siteUrl}/.well-known/greenthread-key` : "/.well-known/greenthread-key",
      },
    };
    const signed = await signPassport(payload, await signingKey);

    const { data: published, error: pubErr } = await admin.rpc("publish_passport", {
      p_passport: draft.id,
      p_payload: payload,
      p_sha256: signed.sha256,
      p_signature: signed.signature,
      p_key_id: keyId,
      p_slug: slug,
      p_published_at: publishedAt,
      p_actor: userId,
      p_reason: body.reason ?? null,
    });
    if (pubErr) return error(409, "publish_failed", pubErr.message);

    return json({
      passport: published,
      verify_url: payload.passport.verify_url,
      sha256: signed.sha256,
      signature: signed.signature,
      key_id: keyId,
    });
  } catch (e) {
    console.error("sign_passport failed", e);
    return error(500, "internal", "could not sign the passport");
  }
});
