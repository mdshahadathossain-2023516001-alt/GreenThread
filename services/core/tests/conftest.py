"""Test database: built from the real migrations + seed on a local Postgres.

Set TEST_DATABASE_ADMIN_URL (default postgresql://postgres@127.0.0.1:54329/postgres).
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest

ROOT = Path(__file__).resolve().parents[3]
ADMIN_URL = os.environ.get("TEST_DATABASE_ADMIN_URL", "postgresql://postgres@127.0.0.1:54329/postgres")
DB_NAME = "greenthread_core_test"
DB_URL = ADMIN_URL.rsplit("/", 1)[0] + "/" + DB_NAME

os.environ["DATABASE_URL"] = DB_URL
os.environ["CORE_API_KEY"] = "test-core-key"
os.environ["BILL_LLM"] = "off"
os.environ["EMBEDDINGS_PROVIDER"] = "hashing"          # offline embeddings for tests
# hashing vectors score lower than real embeddings for the same match; tests of the
# 0.75 production threshold set it explicitly (test_kb_sections.py)
os.environ["RETRIEVAL_MIN_SIMILARITY"] = "0.3"
os.environ["SUPABASE_JWT_SECRET"] = "test-jwt-secret-with-at-least-32-bytes"
os.environ.pop("ANTHROPIC_API_KEY", None)
os.environ.pop("OPENAI_API_KEY", None)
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


@pytest.fixture(scope="session", autouse=True)
def database():
    _build_db()
    # 45 days of synthetic data is enough for the factory model and anomaly baselines
    subprocess.run([sys.executable, str(ROOT / "scripts/seed_readings.py"), "--days", "45", "--database-url", DB_URL],
                   check=True, capture_output=True)
    yield DB_URL
    from app.db import close_pool

    close_pool()


@pytest.fixture
def conn(database):
    with psycopg.connect(database, row_factory=psycopg.rows.dict_row) as c:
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
def fake_ai():
    """Every test runs with an offline Anthropic stand-in (tests/fake_anthropic.py);
    a test scripts it by setting fake_ai.script / fake_ai.batch_script."""
    from app.ai import client as ai

    from .fake_anthropic import FakeAnthropic

    fake = FakeAnthropic()
    ai.set_client(fake)
    yield fake
    ai.set_client(None)
