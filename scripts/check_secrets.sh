#!/usr/bin/env bash
# Fails if an API key or private key is committed, or if a server-only secret
# (or its name) reaches the browser bundle. Run after `npm run build`.
set -euo pipefail
cd "$(dirname "$0")/.."
status=0

# 1. committed files: real-looking keys (example files hold names, never values)
if git grep -nIE 'sk-ant-[A-Za-z0-9_-]{20,}|sk-(proj-)?[A-Za-z0-9]{32,}|-----BEGIN (EC |RSA |OPENSSH )?PRIVATE KEY-----|eyJhbGciOi[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}' -- ':!package-lock.json'; then
  echo "::error::a key or token appears in committed files"; status=1
fi
if git grep -nIE '^(ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SERVICE_KEY|SUPABASE_JWT_SECRET|CORE_API_KEY|PASSPORT_SIGNING_KEY)=.+' -- '*.env*' ':!*.example' ; then
  echo "::error::a secret value is set in a committed env file"; status=1
fi

# 2. browser bundle: no server-only secret names or values
bundle=apps/web/.next/static
if [ -d "$bundle" ]; then
  if grep -rlE 'SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SERVICE_KEY|SUPABASE_JWT_SECRET|CORE_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|PASSPORT_SIGNING_KEY|service_role|sk-ant-|AIza[0-9A-Za-z_-]{30}' "$bundle"; then
    echo "::error::a server-only secret or its name is in the browser bundle"; status=1
  fi
  for v in "${CORE_API_KEY:-}" "${SUPABASE_SERVICE_ROLE_KEY:-}" "${ANTHROPIC_API_KEY:-}" "${OPENAI_API_KEY:-}" "${GEMINI_API_KEY:-}"; do
    if [ -n "$v" ] && grep -rqF "$v" "$bundle"; then echo "::error::a secret value is in the browser bundle"; status=1; fi
  done
else
  echo "no build found at $bundle; run npm run build first" >&2; status=1
fi
[ $status -eq 0 ] && echo "secrets check: ok"
exit $status
