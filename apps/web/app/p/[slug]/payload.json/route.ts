import { errorBody, json } from "@/lib/http";
import { getPublicPassport } from "@/lib/public-passport";

// GET /p/{slug}/payload.json: the signed payload with its hash and signature,
// in the format scripts/verify_passport.py reads.
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await getPublicPassport(slug).catch(() => null);
  if (!p) return json(errorBody("not_found", "passport not found"), { status: 404 });
  return json(
    {
      payload: p.payload,
      sha256: p.sha256,
      signature: p.signature,
      key_id: p.key_id,
      status: p.status,
      latest_slug: p.latest_slug,
    },
    {
      headers: {
        "cache-control": "public, max-age=60",
        "content-disposition": `attachment; filename="passport-${p.public_slug}.json"`,
        "access-control-allow-origin": "*",
      },
    },
  );
}
