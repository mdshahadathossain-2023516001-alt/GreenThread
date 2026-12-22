"""Test database: built from the real migrations + seed on a local Postgres.

Set TEST_DATABASE_ADMIN_URL (default postgresql://postgres@127.0.0.1:54329/postgres).
"""
from __future__ import annotations

import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import psycopg
import pytest

ROOT = Path(__file__).resolve().parents[3]
ADMIN_URL = os.environ.get("TEST_DATABASE_ADMIN_URL", "postgresql://postgres@127.0.0.1:54329/postgres")
DB_NAME = "greenthread_core_test"
DB_URL = ADMIN_URL.rsplit("/", 1)[0] + "/" + DB_NAME
# Most tests want data that ends now (anomalies, dashboards, tomorrow's schedule). Tests
# that check model quality use a second database whose data ends at a fixed hour, so the
# series, the hold-out and the metrics are the same whenever the suite runs.
FIXED_DB_NAME = "greenthread_core_test_fixed"
FIXED_DB_URL = ADMIN_URL.rsplit("/", 1)[0] + "/" + FIXED_DB_NAME
FIXED_END = datetime(2026, 12, 12, 0, tzinfo=timezone.utc)
SEED_DAYS = 45

os.environ["DATABASE_URL"] = DB_URL
os.environ["CORE_API_KEY"] = "test-core-key"
os.environ["BILL_LLM"] = "off"
os.environ["EMBEDDINGS_PROVIDER"] = "hashing"          # offline embeddings for tests
os.environ["GEMINI_EMBED_RPM"] = "0"                 # no pacing against the offline Gemini stand-in
# hashing vectors score lower than real embeddings for the same match; tests of the
# 0.75 production threshold set it explicitly (test_kb_sections.py)
os.environ["RETRIEVAL_MIN_SIMILARITY"] = "0.3"
os.environ["SUPABASE_JWT_SECRET"] = "test-jwt-secret-with-at-least-32-bytes"
for _key in ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"):
    os.environ.pop(_key, None)          # no test may call a real model API
os.environ.setdefault("LOCAL_STORAGE_DIR", str(Path(__file__).parent / ".storage"))
# no Supabase Storage in tests: model files go to the local directory, by explicit opt-in
os.environ["ALLOW_LOCAL_MODEL_STORAGE"] = "1"

FACTORY = "f0000000-0000-4000-8000-000000000001"
FACTORY_B = "f0000000-0000-4000-8000-0000000000b2"
USERS = {   # name -> (id, factory, role)
    "admin": ("c1000000-0000-4000-8000-000000000001", FACTORY, "factory_admin"),
    "energy": ("c1000000-0000-4000-8000-000000000002", FACTORY, "energy_manager"),
    "merch": ("c1000000-0000-4000-8000-000000000003", FACTORY, "merchandiser"),
    "admin_b": ("c1000000-0000-4000-8000-000000000004", FACTORY_B, "factory_admin"),
}


def _build_db() -> None:
    with psycopg.connect(ADMIN_URL, autocommit=True) as c:
        c.execute(f"drop database if exists {DB_NAME} with (force)")
        c.execute(f"drop database if exists {FIXED_DB_NAME} with (force)")
        c.execute(f"create database {DB_NAME}")
    files = [ROOT / "supabase/tests/shim/supabase_shim.sql", *sorted((ROOT / "supabase/migrations").glob("*.sql")),
             ROOT / "supabase/seed.sql", ROOT / "supabase/seed_tariffs.sql"]
    with psycopg.connect(DB_URL, autocommit=True) as c:
        for f in files:
            c.execute(f.read_text())
        c.execute("insert into public.factories (id, name, country, city) values (%s, 'Factory B', 'BD', 'Savar')", (FACTORY_B,))
        for name, (uid, fid, role) in USERS.items():
            c.execute("insert into auth.users (id, email) values (%s, %s)", (uid, f"{name}@test"))
            c.execute("insert into public.factory_members (user_id, factory_id, role) values (%s, %s, %s)", (uid, fid, role))
    # copy schema + seed before any readings go in (a template copy needs no open connections)
    with psycopg.connect(ADMIN_URL, autocommit=True) as c:
        c.execute(f"create database {FIXED_DB_NAME} template {DB_NAME}")


def _seed_readings(url: str, *extra: str) -> None:
    subprocess.run([sys.executable, str(ROOT / "scripts/seed_readings.py"), "--days", str(SEED_DAYS),
                    "--database-url", url, *extra], check=True, capture_output=True)


@pytest.fixture(scope="session", autouse=True)
def database():
    _build_db()
    # 45 days of synthetic data is enough for the factory model and anomaly baselines
    _seed_readings(DB_URL)
    yield DB_URL
    from app.db import close_pool

    close_pool()


@pytest.fixture
def conn(database):
    with psycopg.connect(database, row_factory=psycopg.rows.dict_row) as c:
        yield c
        c.rollback()


@pytest.fixture(scope="session")
def fixed_database(database):
    """The same schema and seed, with readings that end at FIXED_END instead of now
    (seeded on first use). Train on it with end=FIXED_END."""
    _seed_readings(FIXED_DB_URL, "--end", FIXED_END.isoformat())
    return FIXED_DB_URL


@pytest.fixture
def fixed_conn(fixed_database):
    with psycopg.connect(fixed_database, row_factory=psycopg.rows.dict_row) as c:
        yield c
        c.rollback()


@pytest.fixture
def client(database):
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c


@pytest.fixture
def headers():
    return {"X-Core-Key": "test-core-key"}


def token_for(name: str, minutes: int = 60) -> str:
    import time

    import jwt

    uid = USERS[name][0]
    return jwt.encode({"sub": uid, "role": "authenticated", "aud": "authenticated", "email": f"{name}@test",
                       "exp": int(time.time()) + minutes * 60}, os.environ["SUPABASE_JWT_SECRET"], algorithm="HS256")


@pytest.fixture
def user_headers(headers):
    def make(name: str) -> dict:
        return {**headers, "Authorization": f"Bearer {token_for(name)}"}
    return make


@pytest.fixture(autouse=True)
def fake_ai(monkeypatch):
    """Every test runs offline: the Anthropic stand-in (tests/fake_anthropic.py) and the
    Gemini stand-in (tests/fake_gemini.py) replace the real clients, and creating a
    real Gemini client fails. Tests run with LLM_PROVIDER=anthropic unless they use
    the fake_gemini fixture; a test scripts a fake by setting .script / .batch_script."""
    import google.genai

    from app.ai import client as ai

    from .fake_anthropic import FakeAnthropic
    from .fake_gemini import FakeGemini

    class NoRealClient(google.genai.Client):
        def __init__(self, *a, **kw):
            raise AssertionError("tests must not create a real Gemini client")

    monkeypatch.setattr(google.genai, "Client", NoRealClient)
    monkeypatch.setenv("LLM_PROVIDER", "anthropic")
    fake = FakeAnthropic()
    ai.set_client(fake, "anthropic")
    ai.set_client(FakeGemini(), "gemini")
    yield fake
    ai.set_client(None)


@pytest.fixture
def fake_gemini(fake_ai, monkeypatch):
    """The Gemini stand-in, with LLM_PROVIDER=gemini (the production default)."""
    from app.ai import client as ai

    monkeypatch.setenv("LLM_PROVIDER", "gemini")
    return ai.get_client("gemini")
