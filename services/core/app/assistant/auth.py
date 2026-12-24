"""The asking user's identity, and running SQL as that user.

The assistant's tools read factory data with the user's own rights: the
connection switches to the `authenticated` role with the user's JWT claims, so
Postgres row-level security applies exactly as it does for the web app. The
assistant can never read another factory's data.
"""
from __future__ import annotations

import json
from contextlib import contextmanager
from functools import lru_cache

import jwt
from fastapi import Header, HTTPException

from ..config import get_settings


@lru_cache(maxsize=4)
def _jwks_client(url: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(url, cache_keys=True, lifespan=3600)


def verify_token(token: str) -> dict:
    """Verify a Supabase access token; returns its claims."""
    s = get_settings()
    try:
        header = jwt.get_unverified_header(token)
        if header.get("alg") == "HS256":
            if not s.supabase_jwt_secret:
                raise HTTPException(503, detail={"code": "not_configured", "message": "SUPABASE_JWT_SECRET is not set"})
            key, algs = s.supabase_jwt_secret, ["HS256"]
        else:
            if not s.supabase_url:
                raise HTTPException(503, detail={"code": "not_configured", "message": "SUPABASE_URL is not set"})
            key = _jwks_client(f"{s.supabase_url}/auth/v1/.well-known/jwks.json").get_signing_key_from_jwt(token).key
            algs = ["ES256", "RS256", "EdDSA"]
        claims = jwt.decode(token, key, algorithms=algs, audience="authenticated", options={"require": ["sub", "exp"]})
    except HTTPException:
        raise
    except jwt.PyJWTError as e:
        raise HTTPException(401, detail={"code": "unauthorized", "message": "invalid or expired access token"}) from e
    if claims.get("role") != "authenticated":
        raise HTTPException(401, detail={"code": "unauthorized", "message": "a signed-in user is required"})
    return claims


def current_user(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, detail={"code": "unauthorized", "message": "user access token required"})
    return verify_token(authorization[7:].strip())


def optional_user(authorization: str | None = Header(default=None)) -> dict | None:
    return current_user(authorization) if authorization else None


@contextmanager
def as_user(conn, claims: dict):
    """Run statements as the user (role authenticated + JWT claims) inside the current transaction."""
    conn.execute("select set_config('request.jwt.claims', %s, true)",
                 (json.dumps({"sub": claims["sub"], "role": "authenticated", "email": claims.get("email"),
                              "aal": claims.get("aal")}),))   # aal: the database asks for two-step sign-in where it is on
    conn.execute("set local role authenticated")
    try:
        yield conn
    finally:
        conn.execute("reset role")
        conn.execute("select set_config('request.jwt.claims', '', true)")


def is_member(conn, claims: dict, factory_id: str, roles: list[str] | None = None) -> bool:
    with as_user(conn, claims):
        row = conn.execute("select public.is_member(%s::uuid, %s::text[]) as ok", (factory_id, roles)).fetchone()
    return bool(row["ok"] if isinstance(row, dict) else row[0])
