// GreenThread passport crypto: canonical JSON, SHA-256 and Ed25519.
//
// Canonical form follows RFC 8785 (JSON Canonicalization Scheme): object keys
// sorted by UTF-16 code units, no whitespace, ECMAScript number and string
// serialisation. The SHA-256 digest of the UTF-8 canonical bytes is what gets
// signed (raw 32-byte digest, Ed25519, base64url signature).
//
// Only WebCrypto and TextEncoder are used, so this file runs unchanged in
// Deno (Edge Functions), Node 20+ and browsers. The copy in
// supabase/functions/_shared/passport.ts must stay byte-identical (CI checks).

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("canonical JSON cannot encode NaN or Infinity");
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return "[" + value.map((v) => canonicalize(v)).join(",") + "]";
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort(compareUtf16);
      return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(obj[k])).join(",") + "}";
    }
    default:
      throw new TypeError(`canonical JSON cannot encode ${typeof value}`);
  }
}

function compareUtf16(a: string, b: string): number {
  // JS string comparison is already by UTF-16 code unit
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function sha256(data: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) throw new TypeError("invalid hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Hex SHA-256 of the canonical form of a payload. */
export async function passportHash(payload: unknown): Promise<string> {
  return toHex(await sha256(canonicalize(payload)));
}

/** Import an Ed25519 private key given as base64url PKCS#8 DER. */
export async function importPrivateKey(pkcs8B64Url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("pkcs8", fromBase64Url(pkcs8B64Url) as BufferSource, { name: "Ed25519" }, false, ["sign"]);
}

/** Import an Ed25519 public key given as base64url raw 32 bytes. */
export async function importPublicKey(rawB64Url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", fromBase64Url(rawB64Url) as BufferSource, { name: "Ed25519" }, false, ["verify"]);
}

export interface SignedPassport {
  sha256: string;     // hex digest of canonical payload
  signature: string;  // base64url Ed25519 signature over the raw digest
  canonical: string;
}

export async function signPassport(payload: unknown, privateKey: CryptoKey): Promise<SignedPassport> {
  const canonical = canonicalize(payload);
  const digest = await sha256(canonical);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, digest as BufferSource));
  return { sha256: toHex(digest), signature: toBase64Url(sig), canonical };
}

export interface VerifyResult {
  verified: boolean;
  hashMatches: boolean;
  signatureValid: boolean;
  computedSha256: string;
  reason?: string;
}

/**
 * Recompute the hash from the payload and check the signature against the
 * public key. `verified` is true only when both hold.
 */
export async function verifyPassport(input: {
  payload: unknown;
  sha256: string;
  signature: string;
  publicKey: string; // base64url raw Ed25519 key
}): Promise<VerifyResult> {
  let computedSha256 = "";
  try {
    const digest = await sha256(canonicalize(input.payload));
    computedSha256 = toHex(digest);
    const hashMatches = computedSha256 === String(input.sha256).toLowerCase();
    let signatureValid = false;
    try {
      const key = await importPublicKey(input.publicKey);
      signatureValid = await crypto.subtle.verify(
        { name: "Ed25519" }, key, fromBase64Url(input.signature) as BufferSource, digest as BufferSource);
    } catch {
      signatureValid = false;
    }
    const verified = hashMatches && signatureValid;
    return {
      verified, hashMatches, signatureValid, computedSha256,
      reason: verified ? undefined : !hashMatches ? "payload does not match the published hash" : "signature is not valid for this key",
    };
  } catch (e) {
    return { verified: false, hashMatches: false, signatureValid: false, computedSha256, reason: String(e) };
  }
}
