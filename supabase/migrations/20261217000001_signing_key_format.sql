-- signing_keys holds PUBLIC keys and is readable by anyone (passport verification).
-- An Ed25519 public key from scripts/gen_signing_key.mjs is 32 raw bytes in
-- base64url: exactly 43 characters. The private key (base64url PKCS#8) is 64
-- characters starting with "MC4C"; pasting it here by mistake would publish it,
-- so the table now refuses anything that is not a 43-character public key.
alter table public.signing_keys add constraint signing_keys_public_key_format
  check (algorithm <> 'Ed25519' or public_key ~ '^[A-Za-z0-9_-]{43}$');
