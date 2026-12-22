#!/usr/bin/env python3
"""Upload model files saved to local disk (ALLOW_LOCAL_MODEL_STORAGE=1) to Supabase
Storage, and mark their ml_models rows as stored there.

    DATABASE_URL=... SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_KEY=... \
      services/core/.venv/bin/python scripts/move_models_to_storage.py

Each file keeps its path (models/{factory_id|global}/{kind}/{version}.json). Rows
whose local file is gone are marked missing; the next forecast retrains them.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/core"))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    args = ap.parse_args()
    if not args.database_url:
        ap.error("set DATABASE_URL or --database-url")

    import psycopg
    from psycopg.rows import dict_row

    from app import storage
    from app.ml import registry

    if storage.backend() != "supabase":
        print("Supabase Storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_KEY", file=sys.stderr)
        return 2
    moved = missing = 0
    with psycopg.connect(args.database_url, row_factory=dict_row) as conn:
        rows = conn.execute("""select id::text as id, file_path from public.ml_models
                                where missing_at is null and file_path is not null
                                  and coalesce(storage_backend, 'local') = 'local' order by created_at""").fetchall()
        for r in rows:
            bucket, key = registry._split(r["file_path"])
            path = storage._local(bucket, key)
            if not path.exists():
                conn.execute("update public.ml_models set missing_at = now() where id = %s", (r["id"],))
                missing += 1
                print(f"missing {r['file_path']}")
                continue
            ctype = "application/json" if key.endswith(".json") else "application/octet-stream"
            storage.put(bucket, key, path.read_bytes(), ctype)
            conn.execute("update public.ml_models set storage_backend = 'supabase' where id = %s", (r["id"],))
            conn.commit()
            moved += 1
            print(f"stored  {r['file_path']}")
        conn.commit()
    print(f"{moved} model files moved to Supabase Storage, {missing} missing")
    return 0


if __name__ == "__main__":
    import _dotenv                      # services/core/.env, unless already set in the shell

    _dotenv.load()
    sys.exit(main())
