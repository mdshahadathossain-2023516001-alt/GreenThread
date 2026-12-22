#!/usr/bin/env python3
"""Check services/core/.env without showing any secret (safe to paste the output).

    python scripts/check_env.py                 # checks services/core/.env
    python scripts/check_env.py path/to/.env

For each setting it says OK, WARN or MISSING and why. Secret values (keys,
passwords, tokens) are never printed: only whether they are set, their length and
obvious mistakes (quotes, spaces, a placeholder left in). Non-secret settings such
as LLM_PROVIDER or model names are shown. Standard library only.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
SECRETS = {"GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "SUPABASE_SERVICE_ROLE_KEY",
           "SUPABASE_SERVICE_KEY", "SUPABASE_JWT_SECRET", "CORE_API_KEY", "HF_TOKEN", "SENTRY_DSN", "MQTT_URL"}
MODEL_VARS = ("BILL_MODEL", "TOPIC_MODEL", "PASSPORT_MODEL", "STANDARDS_MODEL", "ASSISTANT_MODEL")
PLACEHOLDERS = re.compile(r"^(<.*>|your[-_ ].*|xxx+|changeme|placeholder.*|\.\.\.|replace[-_ ]?me|todo)$", re.I)

results: list[tuple[str, str, str]] = []


def say(level: str, name: str, msg: str) -> None:
    results.append((level, name, msg))


def parse(path: Path) -> tuple[dict[str, str], list[str]]:
    """KEY=VALUE lines the way python-dotenv (uvicorn --env-file) reads them."""
    raw = path.read_bytes()
    problems = []
    if raw.startswith(b"\xef\xbb\xbf"):
        problems.append("the file starts with a byte-order mark (saved as 'UTF-8 with BOM'): the first setting's name "
                        "will not be recognised; save it as plain UTF-8")
    text = raw.decode("utf-8-sig", errors="replace")
    values: dict[str, str] = {}
    for n, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        s = s.removeprefix("export ").strip()
        if "=" not in s:
            problems.append(f"line {n} has no '=' and is ignored")
            continue
        key, val = s.split("=", 1)
        key, val = key.strip(), val.strip()
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            problems.append(f"line {n}: {key!r} is not a valid variable name")
            continue
        if val[:1] in "\"'" and val[-1:] == val[:1] and len(val) >= 2:
            val = val[1:-1]
        else:
            val = re.split(r"\s+#", val, maxsplit=1)[0].strip()      # inline comment after an unquoted value
        if key in values:
            problems.append(f"{key} is set twice (line {n} wins)")
        values[key] = val
    return values, problems


def secret(env: dict, name: str, required: bool, why: str = "", min_len: int = 20) -> None:
    v = env.get(name, "")
    if not v:
        say("MISSING" if required else "OK", name, ("not set" + (f" ({why})" if why else "")) if required else
            "not set (optional here)")
        return
    issues = []
    if v != v.strip() or any(c.isspace() for c in v):
        issues.append("contains spaces or line breaks")
    if any(c in v for c in "\"'"):
        issues.append("contains quote characters")
    if PLACEHOLDERS.match(v) or v.lower() in ("proxy-injected", "test", "none", "null"):
        issues.append("looks like a placeholder, not a real value")
    if len(v) < min_len:
        issues.append(f"only {len(v)} characters long")
    say("WARN" if issues else "OK", name, f"set, {len(v)} characters" + (": " + "; ".join(issues) if issues else ""))


def main() -> int:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "services/core/.env"
    if not path.exists():
        print(f"MISSING  {path}: no such file. Copy services/core/.env.example to it first.")
        return 1
    env, problems = parse(path)
    for p in problems:
        say("WARN", "file", p)
    known = set(parse(ROOT / "services/core/.env.example")[0]) if (ROOT / "services/core/.env.example").exists() else set()
    known |= SECRETS | {"GOOGLE_API_KEY", "GOOGLE_GENAI_API_VERSION", "ALLOW_LOCAL_MODEL_STORAGE", "BILL_LLM", "HF_TOKEN",
                        "EMBEDDINGS_PROVIDER", "LLM_PROVIDER", "LOCAL_STORAGE_DIR", "SUPABASE_SERVICE_KEY"}

    # AI provider and its key
    prov = (env.get("LLM_PROVIDER") or "gemini").strip().lower()
    if prov not in ("gemini", "anthropic"):
        say("WARN", "LLM_PROVIDER", f"{prov!r} is not supported; use gemini or anthropic")
    else:
        say("OK", "LLM_PROVIDER", prov + ("" if env.get("LLM_PROVIDER") else " (default)"))
    gem_key = env.get("GEMINI_API_KEY") or env.get("GOOGLE_API_KEY")
    secret(env, "GEMINI_API_KEY", prov == "gemini" and not env.get("GOOGLE_API_KEY"), "needed for LLM_PROVIDER=gemini")
    secret(env, "ANTHROPIC_API_KEY", prov == "anthropic", "needed for LLM_PROVIDER=anthropic")
    prefix = "gemini-" if prov == "gemini" else "claude-"
    for var in MODEL_VARS:
        v = env.get(var, "")
        if not v:
            say("OK", var, "empty: the provider's default model is used")
        elif not v.startswith(prefix):
            say("WARN", var, f"{v!r} is not a {prov} model; with LLM_PROVIDER={prov} leave it empty or use a {prefix}* model")
        else:
            say("OK", var, v)

    # embeddings
    eprov = (env.get("EMBEDDINGS_PROVIDER") or "gemini").strip().lower()
    emodel = env.get("EMBEDDING_MODEL", "")
    if eprov not in ("gemini", "openai", "hashing"):
        say("WARN", "EMBEDDINGS_PROVIDER", f"{eprov!r} is not supported; use gemini, openai or hashing")
    elif eprov == "hashing":
        say("WARN", "EMBEDDINGS_PROVIDER", "hashing is for tests only: document search will not understand meaning")
    else:
        say("OK", "EMBEDDINGS_PROVIDER", eprov + ("" if env.get("EMBEDDINGS_PROVIDER") else " (default)"))
    if emodel and emodel not in ("bge-m3", "BAAI/bge-m3"):
        ok = emodel.startswith("gemini-embedding") if eprov == "gemini" else emodel == "text-embedding-3-small"
        say("OK" if ok else "WARN", "EMBEDDING_MODEL", emodel if ok else
            f"{emodel!r} does not belong to EMBEDDINGS_PROVIDER={eprov}; leave it empty for the default")
    else:
        say("OK", "EMBEDDING_MODEL", emodel or "empty: the provider's default model is used")
    if eprov == "gemini" and not gem_key:
        say("MISSING", "GEMINI_API_KEY", "also needed for EMBEDDINGS_PROVIDER=gemini")
    if eprov == "openai":
        secret(env, "OPENAI_API_KEY", True, "needed for EMBEDDINGS_PROVIDER=openai")

    # database and Supabase
    db = env.get("DATABASE_URL", "")
    if not db:
        say("MISSING", "DATABASE_URL", "not set (Supabase: Project Settings > Database > connection string)")
    else:
        issues = []
        if re.search(r"\[YOUR[-_ ]?PASSWORD\]|YOUR[-_ ]PASSWORD", db, re.I):
            issues.append("the password is still the [YOUR-PASSWORD] placeholder: put the database password there")
        try:
            u = urlsplit(re.sub(r"\[[^\]@/]*\]", "x", db))          # brackets in a password confuse the parser
            where = f"host {u.hostname}, port {u.port or 5432}, database {u.path.lstrip('/') or '?'}"
        except ValueError:
            u, where = None, "could not be read as a URL"
            issues.append("is not a valid postgresql:// URL (a special character in the password must be %-encoded)")
        if u is not None:
            if u.scheme not in ("postgresql", "postgres"):
                issues.append(f"starts with {u.scheme or '?'}:// instead of postgresql://")
            if u.password is None and "password=" not in db:
                issues.append("has no password")
            m = re.match(r"^[a-z]+://([^:/@]*):(.*)@[^@]*$", db)
            if m:
                user, pw = m.group(1), m.group(2)
                kinds = []
                if pw[:1] == "[" or pw[-1:] == "]":
                    issues.append("the password is wrapped in [ ] brackets: remove them, they were part of the placeholder")
                odd = sorted({c for c in pw if not c.isalnum() and c not in "-_.~%"})
                if odd:
                    issues.append("the password contains " + " ".join(odd) + ": %-encode these (e.g. @ as %40) or use "
                                  "a letters-and-digits password")
                kinds.append(f"password {len(pw)} characters")
                if "pooler.supabase.com" in (u.hostname or "") and not user.startswith("postgres."):
                    issues.append(f"the pooler needs the user postgres.<project-ref>, not {user!r}")
                where += f", user {user}, " + ", ".join(kinds)
        if any(c.isspace() for c in db):
            issues.append("contains spaces")
        say("WARN" if issues else "OK", "DATABASE_URL", where + (": " + "; ".join(issues) if issues else ""))
    sb = env.get("SUPABASE_URL", "")
    if not sb:
        say("WARN", "SUPABASE_URL", "not set: bills and trained models cannot use Supabase Storage")
    elif re.fullmatch(r"http://(127\.0\.0\.1|localhost):\d+/?", sb):
        say("OK", "SUPABASE_URL", f"{sb} (a local `supabase start` stack)")
    elif not re.fullmatch(r"https://[a-z0-9]{20}\.supabase\.co/?", sb):
        say("WARN", "SUPABASE_URL", f"{sb!r} does not look like https://<project-ref>.supabase.co")
    else:
        say("OK", "SUPABASE_URL", sb)
    if db and sb:
        local_db = re.search(r"@(127\.0\.0\.1|localhost)[:/]", db) is not None
        local_sb = re.match(r"http://(127\.0\.0\.1|localhost)", sb) is not None
        if local_db != local_sb:
            say("WARN", "DATABASE_URL", "points to a " + ("local" if local_db else "hosted") + " database but SUPABASE_URL to a "
                + ("local" if local_sb else "hosted") + " project: both (and the service key) must be the same project")
    if env.get("SUPABASE_SERVICE_ROLE_KEY") or env.get("SUPABASE_SERVICE_KEY") or sb:
        name = "SUPABASE_SERVICE_ROLE_KEY" if env.get("SUPABASE_SERVICE_ROLE_KEY") or not env.get("SUPABASE_SERVICE_KEY") \
            else "SUPABASE_SERVICE_KEY"
        secret(env, name, bool(sb), "needed with SUPABASE_URL for Storage")
    secret(env, "CORE_API_KEY", True, "shared with the web app and pg_cron (app_settings.core_api_key)", min_len=32)
    secret(env, "SUPABASE_JWT_SECRET", False)

    unknown = sorted(k for k in env if k not in known)
    if unknown:
        say("WARN", "file", "names not used by the service (typo?): " + ", ".join(unknown))

    width = max(len(n) for _, n, _ in results)
    for level, name, msg in results:
        print(f"{level:8} {name:{width}}  {msg}")
    bad = [r for r in results if r[0] != "OK"]
    print("\n" + ("All settings look fine." if not bad else f"{len(bad)} item(s) to look at."))
    print("No secret values were printed.")
    return 1 if any(r[0] == "MISSING" for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
