#!/usr/bin/env python3
"""Copy simulated factories from a local database to a hosted Supabase project over
its REST API (HTTPS only; no database password needed).

    DATABASE_URL=postgresql://postgres@127.0.0.1:54329/gt_dev \
    SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_KEY=... \
      services/core/.venv/bin/python scripts/copy_factory_to_supabase.py \
        --factory f0000000-0000-4000-8000-0000000000c1 --factory f0000000-0000-4000-8000-0000000000c2

Rows are copied in foreign-key order: factories, lines, meters, orders,
production_logs, readings, machine_readings, simulated_events. Rows that already
exist are left alone (resolution=ignore-duplicates), so the copy can be re-run.
emissions_hourly is not copied: run public.rollup_hourly(from, to, factory) on the
target afterwards so the carbon numbers are computed there, in SQL.
"""
from __future__ import annotations

import argparse
import datetime as dt
import decimal
import json
import os
import sys
import time
import uuid

# (table, where clause on the source; %(f)s is the list of factory ids)
TABLES: list[tuple[str, str]] = [
    ("factories", "id = any(%(f)s)"),
    ("lines", "factory_id = any(%(f)s)"),
    ("meters", "factory_id = any(%(f)s)"),
    ("orders", "factory_id = any(%(f)s)"),
    ("production_logs", "factory_id = any(%(f)s)"),
    ("readings", "meter_id in (select id from public.meters where factory_id = any(%(f)s))"),
    ("machine_readings", "factory_id = any(%(f)s)"),
    ("simulated_events", "factory_id = any(%(f)s)"),
]


def _json_default(v):
    if isinstance(v, (dt.datetime, dt.date, dt.time)):
        return v.isoformat()
    if isinstance(v, uuid.UUID):
        return str(v)
    if isinstance(v, decimal.Decimal):
        return str(v)
    if isinstance(v, dt.timedelta):
        return f"{v.total_seconds()} seconds"
    raise TypeError(f"cannot send {type(v).__name__}")


def _post(client, url: str, table: str, rows: list[dict]) -> None:
    body = json.dumps(rows, default=_json_default)
    for attempt in range(5):
        try:
            r = client.post(f"{url}/rest/v1/{table}", content=body,
                            headers={"Prefer": "return=minimal,resolution=ignore-duplicates"})
        except Exception as e:  # network hiccup: back off and retry
            err = str(e)
        else:
            if r.status_code < 300:
                return
            err = f"{r.status_code} {r.text[:500]}"
            if r.status_code < 500 and r.status_code != 429:
                break
        time.sleep(2 ** attempt)
    raise RuntimeError(f"insert into {table} failed: {err}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--supabase-url", default=os.environ.get("SUPABASE_URL"))
    ap.add_argument("--factory", action="append", required=True, help="factory id; repeat for more")
    ap.add_argument("--batch", type=int, default=2000)
    args = ap.parse_args()
    key = os.environ.get("SUPABASE_SERVICE_KEY")
    if not (args.database_url and args.supabase_url and key):
        ap.error("set DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_KEY")

    import httpx
    import psycopg
    from psycopg.rows import dict_row

    headers = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ") and key.count(".") == 2:  # legacy JWT service key
        headers["Authorization"] = f"Bearer {key}"
    url = args.supabase_url.rstrip("/")
    factories = [str(uuid.UUID(f)) for f in args.factory]

    with psycopg.connect(args.database_url, row_factory=dict_row) as conn, \
            httpx.Client(headers=headers, timeout=120) as client:
        for table, where in TABLES:
            sent = 0
            with conn.cursor(name=f"copy_{table}") as cur:
                cur.itersize = args.batch
                cur.execute(f"select * from public.{table} where {where}", {"f": factories})
                while batch := cur.fetchmany(args.batch):
                    _post(client, url, table, batch)
                    sent += len(batch)
            print(f"{table}: {sent} rows sent", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
