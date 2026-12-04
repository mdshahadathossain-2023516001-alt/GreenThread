#!/usr/bin/env node
// Generate an Ed25519 passport signing key.
//   node scripts/gen_signing_key.mjs [key_id]
// Prints the secrets to store (Supabase secrets, never the repo) and the SQL
// that publishes the public key.
import { generateKeyPairSync } from "node:crypto";

const kid = process.argv[2] ?? `gt-${new Date().toISOString().slice(0, 10)}`;
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const pkcs8 = b64url(privateKey.export({ format: "der", type: "pkcs8" }));
const raw = b64url(publicKey.export({ format: "der", type: "spki" }).subarray(-32));

console.log(`# 1. Store the private key as Edge Function secrets (do not commit):
supabase secrets set PASSPORT_KEY_ID=${kid} PASSPORT_SIGNING_KEY=${pkcs8}

# 2. Publish the public key:
insert into public.signing_keys (key_id, public_key) values ('${kid}', '${raw}');

# 3. (local dev) put these in supabase/functions/.env
PASSPORT_KEY_ID=${kid}
PASSPORT_SIGNING_KEY=${pkcs8}`);
