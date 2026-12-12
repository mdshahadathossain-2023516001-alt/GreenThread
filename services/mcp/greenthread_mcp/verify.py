"""Passport verification for the verify_passport tool: the same canonical JSON,
SHA-256 and Ed25519 check as scripts/verify_passport.py (the buyer's standalone
verifier), loaded from that file so there is one implementation in Python."""
from __future__ import annotations

import importlib.util
from functools import lru_cache

from . import REPO


@lru_cache
def _module():
    path = REPO / "scripts" / "verify_passport.py"
    spec = importlib.util.spec_from_file_location("greenthread_verify_passport", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"verifier not found at {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def verify(payload, sha256_hex: str, signature: str, public_key_b64url: str) -> dict:
    return _module().verify(payload, sha256_hex, signature, public_key_b64url)
