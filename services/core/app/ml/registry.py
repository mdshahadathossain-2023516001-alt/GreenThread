"""Model registry: model files in Storage ('models' bucket) + rows in ml_models.

XGBoost models are stored as JSON (models/{factory_id|global}/{kind}/{version}.json):
{"meta": {...}, "booster": <XGBoost JSON model>}. Older pickled models (.pkl)
can still be read.
"""
from __future__ import annotations

import json
import pickle
from datetime import datetime, timezone

from psycopg.rows import dict_row

from .. import storage


def _version() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")


def _insert(conn, *, factory_id, kind, version, algorithm, trained_from, trained_to, test_error, metrics, path) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(
            """insert into public.ml_models (factory_id, kind, version, algorithm, trained_from, trained_to, test_error, metrics, file_path)
               values (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s) returning id::text, version, file_path""",
            (factory_id, kind, version, algorithm, trained_from, trained_to, test_error, json.dumps(metrics, default=str), path)).fetchone()


def save_json(conn, *, factory_id: str | None, kind: str, algorithm: str, document: dict, trained_from, trained_to,
              test_error: float | None, metrics: dict) -> dict:
    version = _version()
    path = f"{factory_id or 'global'}/{kind}/{version}.json"
    storage.put("models", path, json.dumps(document).encode(), "application/json")
    return _insert(conn, factory_id=factory_id, kind=kind, version=version, algorithm=algorithm, trained_from=trained_from,
                   trained_to=trained_to, test_error=test_error, metrics=metrics, path=path)


def save(conn, *, factory_id: str | None, kind: str, algorithm: str, model, trained_from, trained_to,
         test_error: float | None, metrics: dict) -> dict:
    """Pickle fallback for models without a portable format."""
    version = _version()
    path = f"{factory_id or 'global'}/{kind}/{version}.pkl"
    storage.put("models", path, pickle.dumps(model))
    return _insert(conn, factory_id=factory_id, kind=kind, version=version, algorithm=algorithm, trained_from=trained_from,
                   trained_to=trained_to, test_error=test_error, metrics=metrics, path=path)


def latest(conn, factory_id: str | None, kind: str, *, own_only: bool = False) -> dict | None:
    """Factory model if one exists, else the global model (own_only: only that scope)."""
    scope = "factory_id is not distinct from %s" if own_only else "(factory_id = %s or factory_id is null)"
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(
            f"""select id::text, factory_id::text, version, algorithm, trained_to, test_error, metrics, file_path, created_at
                  from public.ml_models
                 where kind = %s and {scope}
                 order by (factory_id is not null) desc, created_at desc limit 1""",
            (kind, factory_id)).fetchone()


def load_json(row: dict) -> dict:
    return json.loads(storage.get("models", row["file_path"]))


def load(row: dict):
    if row["file_path"].endswith(".json"):
        return load_json(row)
    return pickle.loads(storage.get("models", row["file_path"]))   # noqa: S301 - our own bucket
