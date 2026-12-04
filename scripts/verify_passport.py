#!/usr/bin/env python3
"""Verify a GreenThread passport without trusting the GreenThread website.

    python verify_passport.py passport.json [--public-key KEY | --key-url URL]

passport.json is the download from /p/{slug}/payload.json (it holds payload,
sha256, signature and key_id). The public key is fetched from
/.well-known/greenthread-key unless given. Needs: pip install cryptography

Canonical JSON follows RFC 8785 (JCS): sorted keys, no whitespace, ECMAScript
number formatting. The signature is Ed25519 over the raw SHA-256 digest.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import sys
import urllib.request
from decimal import Decimal


def _es_number(x: float | int) -> str:
    if isinstance(x, bool):
        raise TypeError("bool is not a number")
    if isinstance(x, int):
        x = float(x) if abs(x) >= 2**53 else x
        if isinstance(x, int):
            return str(x)
    if not math.isfinite(x):
        raise ValueError("canonical JSON cannot encode NaN or Infinity")
    if x == 0:
        return "0"
    sign = "-" if x < 0 else ""
    d = Decimal(repr(abs(x))).normalize()
    _, digits_t, exp = d.as_tuple()
    digits = "".join(map(str, digits_t))
    k = len(digits)
    n = exp + k  # position of the decimal point
    if k <= n <= 21:
        s = digits + "0" * (n - k)
    elif 0 < n <= 21:
        s = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        s = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        mant = digits if k == 1 else digits[0] + "." + digits[1:]
        s = f"{mant}e{'+' if e > 0 else '-'}{abs(e)}"
    return sign + s


def canonicalize(value) -> str:
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, (int, float)):
        return _es_number(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonicalize(v) for v in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value.keys(), key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonicalize(value[k]) for k in keys) + "}"
    raise TypeError(f"cannot encode {type(value).__name__}")


def _b64url_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def verify(payload, sha256_hex: str, signature: str, public_key_b64url: str) -> dict:
    digest = hashlib.sha256(canonicalize(payload).encode("utf-8")).digest()
    hash_matches = digest.hex() == sha256_hex.lower()
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        from cryptography.exceptions import InvalidSignature

        key = Ed25519PublicKey.from_public_bytes(_b64url_decode(public_key_b64url))
        try:
            key.verify(_b64url_decode(signature), digest)
            sig_ok = True
        except InvalidSignature:
            sig_ok = False
    except ImportError:
        print("warning: 'cryptography' not installed; only the hash was checked", file=sys.stderr)
        sig_ok = False
    return {"verified": hash_matches and sig_ok, "hash_matches": hash_matches,
            "signature_valid": sig_ok, "computed_sha256": digest.hex()}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--public-key", help="base64url raw Ed25519 public key")
    ap.add_argument("--key-url", help="e.g. https://<site>/.well-known/greenthread-key")
    args = ap.parse_args()
    if not args.public_key and not args.key_url:
        ap.error("give --public-key or --key-url")

    doc = json.load(open(args.file, encoding="utf-8"))
    key = args.public_key
    if not key:
        with urllib.request.urlopen(args.key_url) as r:
            keys = json.load(r)["keys"]
        match = [k for k in keys if k["kid"] == doc["key_id"]]
        if not match:
            print(f"key {doc['key_id']} not published at {args.key_url}", file=sys.stderr)
            return 2
        key = match[0]["x"]
    result = verify(doc["payload"], doc["sha256"], doc["signature"], key)
    print(json.dumps(result, indent=2))
    print("VERIFIED" if result["verified"] else "NOT VERIFIED")
    return 0 if result["verified"] else 1


if __name__ == "__main__":
    sys.exit(main())
