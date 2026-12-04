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
os.environ.setdefault("LOCAL_STORAGE_DIR", str(Path(__file__).parent / ".storage"))

FACTORY = "f0000000-0000-4000-8000-000000000001"


def _build_db() -> None:
    with psycopg.connect(ADMIN_URL, autocommit=True) as c:
        c.execute(f"drop database if exists {DB_NAME} with (force)")
        c.execute(f"create database {DB_NAME}")
    files = [ROOT / "supabase/tests/shim/supabase_shim.sql", *sorted((ROOT / "supabase/migrations").glob("*.sql")),
             ROOT / "supabase/seed.sql"]
    with psycopg.connect(DB_URL, autocommit=True) as c:
        for f in files:
            c.execute(f.read_text())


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
