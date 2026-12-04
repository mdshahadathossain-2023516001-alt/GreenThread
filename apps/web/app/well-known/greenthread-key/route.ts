import { errorBody, json } from "@/lib/http";
import { anonClient } from "@/lib/supabase";

export const dynamic = "force-dynamic"; // read at request time; responses carry cache-control

// GET /.well-known/greenthread-key (rewritten here in next.config.ts):
// GreenThread's Ed25519 public keys as OKP JWKs. Retired keys stay listed so
// old passports keep verifying.
export async function GET() {
  const { data, error } = await anonClient()
    .from("signing_keys")
    .select("key_id, algorithm, public_key, created_at, retired_at")
    .order("created_at");
  if (error) return json(errorBody("unavailable", "could not load keys"), { status: 503 });
  return json(
    {
      keys: data.map((k) => ({
        kid: k.key_id,
        kty: "OKP",
        crv: "Ed25519",
        alg: "EdDSA",
        use: "sig",
        x: k.public_key,
        created_at: k.created_at,
        retired_at: k.retired_at,
      })),
    },
    { headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } },
  );
}
