#!/usr/bin/env python3
"""Index the shared starter documents for the compliance assistant (platform admin task).

    DATABASE_URL=... OPENAI_API_KEY=... services/core/.venv/bin/python scripts/load_kb.py [--list scripts/kb_starter.json]

Each document is fetched, split (1,000 characters, 150 overlap), embedded with
text-embedding-3-small and stored as a shared document (factory_id null).
Documents whose title is already indexed are skipped.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/core"))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--list", type=Path, default=ROOT / "scripts/kb_starter.json")
    args = ap.parse_args()
    if not args.database_url:
        ap.error("set DATABASE_URL or --database-url")
    os.environ["DATABASE_URL"] = args.database_url

    import psycopg
    from psycopg.rows import dict_row

    from app import storage
    from app.assistant import store

    items = json.loads(args.list.read_text())["documents"]
    with psycopg.connect(args.database_url, row_factory=dict_row) as conn:
        for item in items:
            exists = conn.execute("select 1 from public.kb_documents where factory_id is null and title = %s",
                                  (item["title"],)).fetchone()
            if exists:
                print(f"skip   {item['title']}")
                continue
            docs, data, ctype = store.load_url(item["url"])
            out = store.index_document(conn, factory_id=None, title=item["title"], doc_type=item["doc_type"],
                                       language=item.get("language", "en"), source_url=item["url"], docs=docs,
                                       storage_path=None, uploaded_by=None)
            ext = "pdf" if ctype == "application/pdf" else "html"
            path = f"shared/{out['document_id']}.{ext}"
            storage.put("kb", path, data, ctype)
            conn.execute("update public.kb_documents set storage_path = %s where id = %s", (path, out["document_id"]))
            conn.commit()
            print(f"{out['status']:6} {item['title']} ({out['chunks']} chunks)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
