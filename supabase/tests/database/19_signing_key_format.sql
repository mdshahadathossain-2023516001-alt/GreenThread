-- signing_keys accepts an Ed25519 public key and refuses a private key.
\set ON_ERROR_STOP on
\echo '19_signing_key_format: public key accepted, private key refused'
insert into public.signing_keys (key_id, public_key) values ('test-public', 'fuhwTOxlktfM8w4xFV1b1GSAefXhrBXgN6cugl-5ShM');
do $$
declare ok boolean := false;
begin
  begin
    insert into public.signing_keys (key_id, public_key)
      values ('test-private', 'MC4CAQAwBQYDK2VwBCIEIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  exception when check_violation then ok := true; end;
  assert ok, 'a 64-character PKCS#8 private key is refused';
end $$;
\echo '19_signing_key_format: ok'
