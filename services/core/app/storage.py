"""Object storage: Supabase Storage when configured, else a local directory."""
from __future__ import annotations

from pathlib import Path

import httpx

from .config import get_settings


def _local(bucket: str, path: str) -> Path:
    p = (Path(get_settings().local_storage_dir) / bucket / path).resolve()
    root = (Path(get_settings().local_storage_dir) / bucket).resolve()
    if root not in p.parents and p != root:
        raise ValueError("path escapes the bucket")
    return p


def _remote() -> tuple[str, dict] | None:
    s = get_settings()
    if s.supabase_url and s.supabase_service_key:
        return s.supabase_url + "/storage/v1/object", {
            "Authorization": f"Bearer {s.supabase_service_key}", "apikey": s.supabase_service_key}
    return None


def put(bucket: str, path: str, data: bytes, content_type: str = "application/octet-stream") -> str:
    remote = _remote()
    if remote:
        base, headers = remote
        r = httpx.post(f"{base}/{bucket}/{path}", content=data,
                       headers={**headers, "Content-Type": content_type, "x-upsert": "true"}, timeout=60)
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
        r.raise_for_status()
        return r.content
    return _local(bucket, path).read_bytes()
