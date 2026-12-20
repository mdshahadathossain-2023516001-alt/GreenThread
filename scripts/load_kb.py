#!/usr/bin/env python3
"""Index the shared knowledge-base documents for the compliance assistant (platform admin task).

    DATABASE_URL=... GEMINI_API_KEY=... services/core/.venv/bin/python scripts/load_kb.py [options]
    (embeddings: EMBEDDINGS_PROVIDER=gemini by default; =openai needs OPENAI_API_KEY)

    --list FILE        documents to index (default scripts/kb_starter.json)
    --rechunk          re-index documents that are already indexed (by section, with topics)
    --file TITLE=PATH  index a local copy instead of downloading (e.g. EUR-Lex refuses automated downloads)
    --reference        rebuild the emission-factor and BERC tariff documents from the database

Each document is fetched, split by section (headings or PDF outline, then pieces of
at most 1,500 characters with a 150-character overlap), tagged with its topics,
source and year, embedded with EMBEDDING_MODEL and stored as a shared document
(factory_id null). Entries with "skip": true (e.g. a document whose URL is still a
TODO) are listed and left out.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/core"))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--list", type=Path, default=ROOT / "scripts/kb_starter.json")
    ap.add_argument("--rechunk", action="store_true", help="re-index documents that are already indexed")
    ap.add_argument("--file", action="append", default=[], metavar="TITLE=PATH", help="use a local copy for this title")
    ap.add_argument("--reference", action="store_true", help="rebuild the reference documents from the database")
    args = ap.parse_args()
    if not args.database_url:
        ap.error("set DATABASE_URL or --database-url")
    os.environ["DATABASE_URL"] = args.database_url
    # every Gemini passage vector is kept here as it arrives, so a run stopped by a quota
    # resumes without sending the same passages again (services/core/.data is not committed)
    os.environ.setdefault("GEMINI_EMBED_CACHE", str(ROOT / "services/core/.data/embed-cache.jsonl"))
    items = json.loads(args.list.read_text())["documents"]
    titles = [item["title"] for item in items]
    files = {}
    for f in args.file:
        title, sep, path = f.partition("=")
        if not sep or not title.strip() or not path.strip():
            ap.error(f'--file needs "TITLE=PATH", got {f!r}. Titles:\n  ' + "\n  ".join(titles))
        if title.strip() not in titles:
            ap.error(f"--file: no document titled {title.strip()!r} in {args.list.name}. Titles:\n  " + "\n  ".join(titles))
        if not Path(path.strip().strip('"')).is_file():
            ap.error(f"--file: {path.strip()!r} is not a file")
        files[title.strip()] = path.strip().strip('"')

    import logging

    import psycopg
    from psycopg.rows import dict_row

    logging.getLogger("pypdf").setLevel(logging.ERROR)     # font-encoding notices from some PDFs are harmless
    progress = logging.StreamHandler(sys.stdout)            # "<title>: N passages ...", "embedded 50/N passages"
    progress.setFormatter(logging.Formatter("        %(message)s"))
    kb_log = logging.getLogger("greenthread.kb")
    kb_log.addHandler(progress)
    kb_log.setLevel(logging.INFO)
    kb_log.propagate = False
    from app import storage
    from app.assistant import reference, store

    failed = 0
    with psycopg.connect(args.database_url, row_factory=dict_row) as conn:
        if args.reference:
            for r in reference.refresh(conn):
                print(f"{r.get('status', 'ready'):7} {r['title']} ({r.get('chunks', 0)} chunks)")
            conn.commit()
        for item in items:
            title = item["title"]
            if item.get("skip"):
                print(f"todo    {title}: {item.get('TODO', 'skipped')}")
                continue
            existing = conn.execute("select id::text as id from public.kb_documents where factory_id is null and title = %s",
                                    (title,)).fetchone()
            if existing and not args.rechunk:
                print(f"skip    {title}")
                continue
            try:
                if title in files:
                    path = Path(files[title])
                    data = path.read_bytes()
                    ctype = mimetypes.guess_type(path.name)[0] or "text/plain"
                    docs = (store.load_pdf(data, str(path)) if ctype == "application/pdf" else
                            [store.Document(page_content=store.html_text(data.decode("utf-8", "replace")), metadata={})]
                            if ctype == "text/html" else store.load_text(data, str(path)))
                else:
                    docs, data, ctype = store.load_url(item["url"])
            except Exception as e:  # noqa: BLE001 - report and carry on with the other documents
                print(f"failed  {title}: {e}")
                failed += 1
                continue
            print(f"loading {title}", flush=True)
            try:
                out = store.index_document(conn, factory_id=None, title=title, doc_type=item["doc_type"],
                                           language=item.get("language", "en"), source_url=item.get("url"), docs=docs,
                                           storage_path=None, uploaded_by=None, topics=item.get("topics"),
                                           source=item.get("source"), year=item.get("year"), version=item.get("version"),
                                           document_id=existing["id"] if existing else None)
                ext = "pdf" if ctype == "application/pdf" else "html" if ctype == "text/html" else "txt"
                path = f"shared/{out['document_id']}.{ext}"
                storage.put("kb", path, data, ctype)
                conn.execute("update public.kb_documents set storage_path = %s where id = %s", (path, out["document_id"]))
                conn.commit()                    # each finished document is kept, so a rerun resumes here
            except store.QuotaExceeded as e:
                conn.rollback()
                print(f"stopped {title}: {e}")
                print("        Finished documents are saved, and every passage embedded so far is cached. Run the"
                      " same command again once the quota resets: it skips finished documents and only sends"
                      " the passages still missing.")
                return 1
            except Exception as e:  # noqa: BLE001 - report and carry on with the other documents
                conn.rollback()
                print(f"failed  {title}: {e}")
                failed += 1
                continue
            print(f"{out['status']:7} {title} ({out['chunks']} chunks, {out.get('sections', 0)} sections)")
    return 1 if failed else 0


if __name__ == "__main__":
    import _dotenv                      # services/core/.env, unless already set in the shell

    _dotenv.load()
    sys.exit(main())
