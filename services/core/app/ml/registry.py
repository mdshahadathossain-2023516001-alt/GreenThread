"""Model registry: pickled models in Storage ('models' bucket) + rows in ml_models."""
from __future__ import annotations

import json
import pickle
from datetime import datetime, timezone

from psycopg.rows import dict_row

from .. import storage


def save(conn, *, factory_id: str | None, kind: str, algorithm: str, model, trained_from, trained_to,
         test_error: float | None, metrics: dict) -> dict:
    version = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    path = f"{factory_id or 'global'}/{kind}/{version}.pkl"
    storage.put("models", path, pickle.dumps(model))
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(
            """insert into public.ml_models (factory_id, kind, version, algorithm, trained_from, trained_to, test_error, metrics, file_path)
               values (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s) returning id::text, version, file_path""",
            (factory_id, kind, version, algorithm, trained_from, trained_to, test_error, json.dumps(metrics), path)).fetchone()


def latest(conn, factory_id: str | None, kind: str) -> dict | None:
    """Factory model if one exists, else the global model."""
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(
            """select id::text, factory_id::text, version, algorithm, trained_to, test_error, file_path, created_at
                 from public.ml_models
                where kind = %s and (factory_id = %s or factory_id is null)
                order by (factory_id is not null) desc, created_at desc limit 1""",
            (kind, factory_id)).fetchone()


def load(row: dict):
    return pickle.loads(storage.get("models", row["file_path"]))   # noqa: S301 - our own bucket
