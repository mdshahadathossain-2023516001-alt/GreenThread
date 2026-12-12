"""Model registry: model files in Supabase Storage ('models' bucket) + rows in ml_models.

File   models/{factory_id|global}/{kind}/{version}.json in Supabase Storage:
       {"meta": {...}, "booster": <XGBoost JSON model>}. Older pickled models (.pkl)
       can still be read.
Row    ml_models.file_path is that full Storage path; storage_backend says where the
       file was written. A model is never saved only to local disk: without Supabase
       Storage, saving fails unless ALLOW_LOCAL_MODEL_STORAGE=1 (tests, offline
       development), and then a warning is logged every time.
Lost   load_json raises ModelFileMissing when the file is gone and marks the row
       (missing_at), so latest() skips it and the caller can train a replacement.
"""
from __future__ import annotations

import json
import logging
import pickle
from datetime import datetime, timezone

from psycopg.rows import dict_row

from .. import storage
from ..config import get_settings

log = logging.getLogger("greenthread.models")
BUCKET = "models"


class ModelStorageNotConfigured(RuntimeError):
    """Supabase Storage is not configured and local model files were not allowed."""


class ModelFileMissing(storage.ObjectMissing):
    def __init__(self, row: dict, message: str):
        super().__init__(message)
        self.row = row


def _version() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")


def storage_path(factory_id: str | None, kind: str, version: str, ext: str = "json") -> str:
    """The full Storage path the ml_models row points at."""
    return f"{BUCKET}/{factory_id or 'global'}/{kind}/{version}.{ext}"


def _split(path: str) -> tuple[str, str]:
    """'models/a/b.json' -> ('models', 'a/b.json'); paths written before the bucket
    was part of file_path are inside 'models'."""
    return (BUCKET, path[len(BUCKET) + 1:]) if path.startswith(BUCKET + "/") else (BUCKET, path)


def _put(path: str, data: bytes, content_type: str) -> str:
    backend = storage.backend()
    if backend != "supabase":
        if not get_settings().allow_local_model_storage:
            raise ModelStorageNotConfigured(
                "trained models are saved to Supabase Storage: set SUPABASE_URL and SUPABASE_SERVICE_KEY "
                "(ALLOW_LOCAL_MODEL_STORAGE=1 writes to local disk instead, for tests and offline development only)")
        log.warning("saving model %s to the local storage directory only (ALLOW_LOCAL_MODEL_STORAGE=1); "
                    "it will be lost with this machine's disk", path)
    bucket, key = _split(path)
    storage.put(bucket, key, data, content_type)
    return backend


def _insert(conn, *, factory_id, kind, version, algorithm, trained_from, trained_to, test_error, metrics, path,
            backend) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(
            """insert into public.ml_models (factory_id, kind, version, algorithm, trained_from, trained_to, test_error, metrics,
                                             file_path, storage_backend)
               values (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s) returning id::text, version, file_path, storage_backend""",
            (factory_id, kind, version, algorithm, trained_from, trained_to, test_error, json.dumps(metrics, default=str), path,
             backend)).fetchone()


def save_json(conn, *, factory_id: str | None, kind: str, algorithm: str, document: dict, trained_from, trained_to,
              test_error: float | None, metrics: dict) -> dict:
    version = _version()
    path = storage_path(factory_id, kind, version)
    backend = _put(path, json.dumps(document).encode(), "application/json")
    return _insert(conn, factory_id=factory_id, kind=kind, version=version, algorithm=algorithm, trained_from=trained_from,
                   trained_to=trained_to, test_error=test_error, metrics=metrics, path=path, backend=backend)


def save(conn, *, factory_id: str | None, kind: str, algorithm: str, model, trained_from, trained_to,
         test_error: float | None, metrics: dict) -> dict:
    """Pickle fallback for models without a portable format."""
    version = _version()
    path = storage_path(factory_id, kind, version, "pkl")
    backend = _put(path, pickle.dumps(model), "application/octet-stream")
    return _insert(conn, factory_id=factory_id, kind=kind, version=version, algorithm=algorithm, trained_from=trained_from,
                   trained_to=trained_to, test_error=test_error, metrics=metrics, path=path, backend=backend)


def latest(conn, factory_id: str | None, kind: str, *, own_only: bool = False) -> dict | None:
    """Factory model if one exists, else the global model (own_only: only that scope).
    Models whose file was found missing are skipped."""
    scope = "factory_id is not distinct from %s" if own_only else "(factory_id = %s or factory_id is null)"
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(
            f"""select id::text, factory_id::text, version, algorithm, trained_to, test_error, metrics, file_path,
                       storage_backend, created_at
                  from public.ml_models
                 where kind = %s and {scope} and missing_at is null
                 order by (factory_id is not null) desc, created_at desc limit 1""",
            (kind, factory_id)).fetchone()


def _read(conn, row: dict) -> bytes:
    bucket, key = _split(row["file_path"])
    try:
        return storage.get(bucket, key)
    except storage.ObjectMissing as e:
        if conn is not None:
            conn.execute("update public.ml_models set missing_at = now() where id = %s and missing_at is null", (row["id"],))
        log.warning("model %s (%s) is missing from %s storage: %s; it will be replaced",
                    row["id"], row["file_path"], row.get("storage_backend") or "unknown", e)
        raise ModelFileMissing(row, str(e)) from e


def load_json(row: dict, conn=None) -> dict:
    """The model document. With conn, a missing file marks the row so it is skipped."""
    return json.loads(_read(conn, row))


def load(row: dict, conn=None):
    if row["file_path"].endswith(".json"):
        return load_json(row, conn)
    return pickle.loads(_read(conn, row))   # noqa: S301 - our own bucket
