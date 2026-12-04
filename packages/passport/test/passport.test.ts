import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import {
  canonicalize, passportHash, importPrivateKey, signPassport, verifyPassport, toBase64Url,
} from "../src/index.ts";

const vector = JSON.parse(readFileSync(new URL("./vector.json", import.meta.url), "utf8"));
const EXPECTED_CANONICAL: string = vector.expected_canonical;

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pkcs8 = toBase64Url(new Uint8Array(privateKey.export({ format: "der", type: "pkcs8" })));
  const raw = toBase64Url(new Uint8Array(publicKey.export({ format: "der", type: "spki" })).slice(-32));
  return { pkcs8, raw };
}

test("canonical form matches RFC 8785 rules", () => {
  assert.equal(canonicalize(vector.payload), EXPECTED_CANONICAL);
});

test("canonical form ignores key order and whitespace", () => {
  const reverse = (v: any): any =>
    Array.isArray(v) ? v.map(reverse)
      : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reverse(v[k])]))
      : v;
  const reordered = JSON.parse(JSON.stringify(reverse(vector.payload), null, 2));
  assert.notEqual(Object.keys(reordered)[0], Object.keys(vector.payload)[0]);
  assert.equal(canonicalize(reordered), canonicalize(vector.payload));
});

test("hash is stable", async () => {
  const h = await passportHash(vector.payload);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, await passportHash(JSON.parse(JSON.stringify(vector.payload))));
});

test("rejects NaN and Infinity", () => {
  assert.throws(() => canonicalize({ x: NaN }));
  assert.throws(() => canonicalize({ x: Infinity }));
});

test("sign then verify; one changed byte shows Not verified", async () => {
  const { pkcs8, raw } = keyPair();
  const key = await importPrivateKey(pkcs8);
  const payload = structuredClone(vector.payload);
  const signed = await signPassport(payload, key);

  const ok = await verifyPassport({ payload, sha256: signed.sha256, signature: signed.signature, publicKey: raw });
  assert.equal(ok.verified, true);

  // change one byte of the payload (61.38 -> 61.39)
  const tampered = JSON.parse(JSON.stringify(payload).replace("61.38", "61.39"));
  const bad = await verifyPassport({ payload: tampered, sha256: signed.sha256, signature: signed.signature, publicKey: raw });
  assert.equal(bad.verified, false);
  assert.equal(bad.hashMatches, false);
  assert.equal(bad.signatureValid, false);

  // attacker recomputes the hash but cannot re-sign
  const rehashed = await verifyPassport({
    payload: tampered, sha256: await passportHash(tampered), signature: signed.signature, publicKey: raw });
  assert.equal(rehashed.hashMatches, true);
  assert.equal(rehashed.signatureValid, false);
  assert.equal(rehashed.verified, false);

  // wrong key
  const other = keyPair();
  const wrongKey = await verifyPassport({ payload, sha256: signed.sha256, signature: signed.signature, publicKey: other.raw });
  assert.equal(wrongKey.verified, false);
});

test("edge function copy is byte-identical", () => {
  const a = readFileSync(new URL("../src/index.ts", import.meta.url));
  const b = readFileSync(new URL("../../../supabase/functions/_shared/passport.ts", import.meta.url));
  assert.ok(a.equals(b), "run: cp packages/passport/src/index.ts supabase/functions/_shared/passport.ts");
});
