"""Authentication for the core service.

* Internal callers (Next.js server routes, pg_cron) send X-Core-Key.
* Gateways send their own token (Authorization: Bearer ...); only its SHA-256
  is stored, and a revoked token stops ingestion at once.
"""
from __future__ import annotations

import hashlib
import hmac
import secrets

from fastapi import Header, HTTPException

from .config import get_settings


def require_core_key(x_core_key: str | None = Header(default=None)) -> None:
    expected = get_settings().core_api_key
    if not expected:
        raise HTTPException(503, detail={"code": "not_configured", "message": "CORE_API_KEY is not set"})
    if not x_core_key or not hmac.compare_digest(x_core_key, expected):
        raise HTTPException(401, detail={"code": "unauthorized", "message": "invalid or missing X-Core-Key"})


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_gateway_token() -> str:
    return "gt_" + secrets.token_urlsafe(32)


def gateway_meter(conn, token: str) -> dict | None:
    """Return {meter_id, factory_id, max_per_minute} for an active token, else None."""
    return conn.execute(
        """select t.meter_id, t.factory_id, m.max_per_minute
             from public.gateway_tokens t join public.meters m on m.id = t.meter_id
            where t.token_hash = %s and t.revoked_at is null and m.active""",
        (hash_token(token),),
    ).fetchone()
