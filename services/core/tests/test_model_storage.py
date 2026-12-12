"""Model files: saved to Supabase Storage at models/{factory_id}/forecast/{version}.json
(the ml_models row holds that path), and a lost file never fails a forecast."""
from __future__ import annotations

import dataclasses
import logging
from types import SimpleNamespace

import pytest

from app import storage
from app.config import get_settings
from app.ml import forecast, registry

from .conftest import FACTORY


def local_file(row) -> "storage.Path":
    bucket, key = registry._split(row["file_path"])
    return storage._local(bucket, key)


def own_rows(conn, factory_id):
    return conn.execute("select id::text as id, file_path, missing_at, storage_backend, metrics from public.ml_models "
                        "where kind = 'forecast' and factory_id is not distinct from %s order by created_at",
                        (factory_id,)).fetchall()


def test_missing_model_file_is_retrained_on_forecast(client, headers, conn, caplog):
    r = client.post("/forecast", json={"factory_id": FACTORY}, headers=headers)
    assert r.status_code == 200, r.text
    first = registry.latest(conn, FACTORY, "forecast")
    assert first["factory_id"] == FACTORY and first["file_path"] == f"models/{FACTORY}/forecast/{first['version']}.json"
    local_file(first).unlink()                         # the worker restarted and its disk is gone

    with caplog.at_level(logging.WARNING):
        r = client.post("/forecast", json={"factory_id": FACTORY}, headers=headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["hours"] == 24 and body["rows_written"] > 0 and body["kwh_total"] > 0, "the forecast is still served"

    new = registry.latest(conn, FACTORY, "forecast")
    assert new["id"] != first["id"] and body["model_id"] == new["id"]
    assert new["file_path"] == f"models/{FACTORY}/forecast/{new['version']}.json"
    assert local_file(new).exists(), "a new model file was saved"
    assert new["metrics"]["trained_because"] == f"replaces model {first['id']}, whose file was missing"
    old = next(x for x in own_rows(conn, FACTORY) if x["id"] == first["id"])
    assert old["missing_at"] is not None, "the lost model is marked and skipped from now on"
    assert any("missing" in m and "retraining" in m for m in caplog.messages)


def test_too_little_data_falls_back_to_the_global_model(conn, caplog):
    forecast.train(conn, None)
    factory_row = forecast.train(conn, FACTORY)
    conn.execute("update public.ml_models set missing_at = now() where kind = 'forecast' and factory_id = %s and id <> %s",
                 (FACTORY, factory_row["model_id"]))
    local_file(registry.latest(conn, FACTORY, "forecast")).unlink()
    with caplog.at_level(logging.WARNING):
        row, model = forecast.load_model(conn, FACTORY, min_days=10_000)     # far more data than the factory has
    assert row["factory_id"] is None, "served by the global model"
    assert model.serve in ("xgboost", "baseline")
    assert any("falling back to the global model" in m for m in caplog.messages)


def test_lost_global_model_is_rebuilt(conn):
    conn.execute("update public.ml_models set missing_at = now() where kind = 'forecast' and factory_id = %s", (FACTORY,))
    glob = registry.latest(conn, None, "forecast", own_only=True) or registry.latest(
        conn, None, "forecast", own_only=True)
    if glob is None:
        forecast.train(conn, None)
        glob = registry.latest(conn, None, "forecast", own_only=True)
    local_file(glob).unlink()
    row, model = forecast.load_model(conn, FACTORY, min_days=10_000)
    assert row["factory_id"] is None and row["id"] != glob["id"]
    assert local_file(row).exists() and row["file_path"].startswith("models/global/forecast/")
    assert row["metrics"]["trained_because"].endswith("whose file was missing")


def test_models_are_never_saved_only_to_local_disk_without_opt_in(conn, monkeypatch):
    strict = dataclasses.replace(get_settings(), allow_local_model_storage=False)
    monkeypatch.setattr(registry, "get_settings", lambda: strict)
    assert storage.backend() == "local"
    with pytest.raises(registry.ModelStorageNotConfigured):
        forecast.train(conn, FACTORY)


@pytest.fixture
def supabase_storage(monkeypatch):
    """An in-memory stand-in for the Supabase Storage HTTP API (buckets and objects).
    The project starts with no 'models' bucket, as a freshly created one does."""
    url = "https://dev-project.supabase.test"
    base = url + "/storage/v1/object"
    settings = dataclasses.replace(get_settings(), supabase_url=url, supabase_service_key="sb_secret_placeholder",
                                   allow_local_model_storage=False)            # Storage, never local disk
    monkeypatch.setattr(storage, "get_settings", lambda: settings)
    monkeypatch.setattr(registry, "get_settings", lambda: settings)
    objects: dict[str, bytes] = {}
    buckets: set[str] = set()
    seen_headers: list[dict] = []

    def resp(code, text="{}", content=b""):
        return SimpleNamespace(status_code=code, text=text, content=content, raise_for_status=lambda: None)

    def post(url_, content=None, headers=None, timeout=None, json=None):
        seen_headers.append(headers)
        if url_ == url + "/storage/v1/bucket":
            buckets.add(json["id"])
            assert json["public"] is False
            return resp(200)
        assert url_.startswith(base + "/") and headers["x-upsert"] == "true"
        key = url_[len(base) + 1:]
        if key.split("/")[0] not in buckets:
            return resp(400, '{"statusCode":"404","error":"Bucket not found","message":"Bucket not found"}')
        objects[key] = content
        return resp(200)

    def get(url_, headers=None, timeout=None):
        key = url_[len(base) + 1:]
        if key not in objects:        # what Supabase Storage answers for a missing object
            return resp(400, '{"statusCode":"404","error":"not_found","message":"Object not found"}')
        return resp(200, "", objects[key])

    monkeypatch.setattr(storage.httpx, "post", post)
    monkeypatch.setattr(storage.httpx, "get", get)
    return SimpleNamespace(objects=objects, buckets=buckets, headers=seen_headers)


def test_models_go_to_supabase_storage_and_are_rebuilt_when_missing(conn, supabase_storage):
    out = forecast.train(conn, FACTORY)
    row = registry.latest(conn, FACTORY, "forecast")
    key = f"{FACTORY}/forecast/{row['version']}.json"
    assert row["id"] == out["model_id"] and row["storage_backend"] == "supabase"
    assert row["file_path"] == f"models/{key}" and f"models/{key}" in supabase_storage.objects
    assert supabase_storage.buckets == {"models"}, "the private bucket was created on first upload"
    assert all(h["apikey"] == "sb_secret_placeholder" and "Authorization" not in h for h in supabase_storage.headers), \
        "a secret key goes in the apikey header only"
    assert not local_file(row).exists(), "nothing written to local disk"

    del supabase_storage.objects[f"models/{key}"]      # the object is gone from the bucket
    got, model = forecast.load_model(conn, FACTORY)
    assert got["id"] != row["id"] and got["storage_backend"] == "supabase"
    assert got["file_path"] in supabase_storage.objects, "the replacement was uploaded to Storage"
    assert model.booster is not None or model.serve == "baseline"
