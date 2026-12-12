"""Object storage: Supabase Storage when configured, else a local directory.

A missing object raises ObjectMissing with either backend, so callers can recover
(e.g. retrain a model) instead of failing on a backend-specific error.
"""
from __future__ import annotations

from pathlib import Path

import httpx

from .config import get_settings


class ObjectMissing(LookupError):
    """The object is not in the bucket (deleted, or written to a disk that is gone)."""


def backend() -> str:
    """'supabase' when Supabase Storage is configured, else 'local'."""
    return "supabase" if _remote() else "local"


def _local(bucket: str, path: str) -> Path:
    p = (Path(get_settings().local_storage_dir) / bucket / path).resolve()
    root = (Path(get_settings().local_storage_dir) / bucket).resolve()
    if root not in p.parents and p != root:
        raise ValueError("path escapes the bucket")
    return p


def _headers(key: str) -> dict:
    """The key goes in the apikey header (Supabase secret keys, sb_secret_...). A legacy
    service_role key is a JWT and is also sent as the bearer token."""
    h = {"apikey": key}
    if key.count(".") == 2 and key.startswith("eyJ"):
        h["Authorization"] = f"Bearer {key}"
    return h


def _remote() -> tuple[str, dict] | None:
    s = get_settings()
    if s.supabase_url and s.supabase_service_key:
        return s.supabase_url + "/storage/v1/object", _headers(s.supabase_service_key)
    return None


def _bucket_missing(r) -> bool:
    return r.status_code in (400, 404) and "bucket not found" in r.text.lower()


def ensure_bucket(bucket: str) -> None:
    """Create a private bucket (the migrations create them on a full Supabase stack;
    this covers a project whose schema has not been applied yet)."""
    s = get_settings()
    r = httpx.post(f"{s.supabase_url}/storage/v1/bucket", json={"id": bucket, "name": bucket, "public": False},
                   headers=_headers(s.supabase_service_key), timeout=60)
    if r.status_code not in (200, 201) and "already exists" not in r.text.lower():
        r.raise_for_status()


def put(bucket: str, path: str, data: bytes, content_type: str = "application/octet-stream") -> str:
    remote = _remote()
    if remote:
        base, headers = remote
        def upload():
            return httpx.post(f"{base}/{bucket}/{path}", content=data,
                              headers={**headers, "Content-Type": content_type, "x-upsert": "true"}, timeout=60)

        r = upload()
        if _bucket_missing(r):
            ensure_bucket(bucket)
            r = upload()
        r.raise_for_status()
    else:
        p = _local(bucket, path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
    return path


def get(bucket: str, path: str) -> bytes:
    remote = _remote()
    if remote:
        base, headers = remote
        r = httpx.get(f"{base}/{bucket}/{path}", headers=headers, timeout=60)
        # Storage answers 404, or 400 with "not_found" in the body, for a missing object
        if r.status_code == 404 or (r.status_code == 400 and "not_found" in r.text.lower().replace(" ", "_")):
            raise ObjectMissing(f"{bucket}/{path} is not in Supabase Storage")
        r.raise_for_status()
        return r.content
    try:
        return _local(bucket, path).read_bytes()
    except FileNotFoundError as e:
        raise ObjectMissing(f"{bucket}/{path} is not in the local storage directory") from e
