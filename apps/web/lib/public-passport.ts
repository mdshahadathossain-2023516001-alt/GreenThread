import { verifyPassport, type VerifyResult } from "@greenthread/passport";
import { anonClient } from "./supabase";

export type PublicPassport = {
  public_slug: string;
  status: "published" | "superseded";
  version: number;
  published_at: string;
  superseded_at: string | null;
  superseded_reason: string | null;
  latest_slug: string | null;
  sha256: string;
  signature: string;
  key_id: string;
  public_key: string | null;
  payload: Record<string, unknown>;
};

export const SLUG = /^[A-Za-z0-9_-]{6,64}$/;

/** Read a published or superseded passport through the public security-definer RPC. */
export async function getPublicPassport(slug: string): Promise<PublicPassport | null> {
  if (!SLUG.test(slug)) return null;
  const { data, error } = await anonClient().rpc("get_public_passport", { p_slug: slug });
  if (error) throw new Error(`passport lookup failed: ${error.message}`);
  return (data as PublicPassport | null) ?? null;
}

/** Recompute the hash from the stored payload and check the Ed25519 signature. */
export async function checkPassport(p: PublicPassport): Promise<VerifyResult> {
  if (!p.public_key) {
    return { verified: false, hashMatches: false, signatureValid: false, computedSha256: "", reason: "signing key not found" };
  }
  return verifyPassport({ payload: p.payload, sha256: p.sha256, signature: p.signature, publicKey: p.public_key });
}

export type PublicPassportText = { summary_en: string; summary_bn: string; points: { text: string; source_ref: string }[]; created_at: string };

/** The AI-written summary, only when verified against the published payload (null otherwise). */
export async function getPublicPassportText(slug: string): Promise<PublicPassportText | null> {
  if (!SLUG.test(slug)) return null;
  const { data, error } = await anonClient().rpc("get_public_passport_text", { p_slug: slug });
  if (error) return null;               // the summary is optional; never block the passport page on it
  return ((data as PublicPassportText[] | null) ?? [])[0] ?? null;
}
