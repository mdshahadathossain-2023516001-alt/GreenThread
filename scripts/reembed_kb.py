#!/usr/bin/env python3
"""Re-embed knowledge-base chunks after the embeddings provider or model changes
(platform admin task), e.g. from OpenAI to Gemini:

    DATABASE_URL=... EMBEDDINGS_PROVIDER=gemini GEMINI_API_KEY=... services/core/.venv/bin/python scripts/reembed_kb.py
    DATABASE_URL=... EMBEDDINGS_PROVIDER=openai OPENAI_API_KEY=... services/core/.venv/bin/python scripts/reembed_kb.py
    DATABASE_URL=... EMBEDDING_MODEL=bge-m3 BGE_M3_URL=... services/core/.venv/bin/python scripts/reembed_kb.py

Every chunk whose embedding_model ("provider/model") differs from the configured one
(or every chunk, with --all) is embedded again (section path + text, as at indexing)
and written to the column for the model's size: 1,536 -> embedding, 1,024 ->
embedding_bge. Searches only compare chunks of the query's own model, so until this
has run, chunks from the old model are not found (the assistant answers "not found"
rather than comparing vectors from two models).

OpenAI text-embedding-3-small and Gemini share the 1,536 column, so switching between
them overwrites the old vectors (switching back needs another run). A switch to or
from BGE-M3 keeps the other column; --drop-other clears it. --dry-run only counts.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/core"))


def reembed(conn, embeddings, *, all_chunks: bool = False, drop_other: bool = False, batch: int = 64,
            dry_run: bool = False) -> int:
    from app.assistant import store

    model, dims = store.spec_of(embeddings)
    col = store.column_for(dims)
    other = "embedding_bge" if col == "embedding" else "embedding"
    where = "" if all_chunks else f"where embedding_model <> %s or {col} is null"
    params = () if all_chunks else (model,)
    rows = conn.execute(f"select id, content, section_path from public.kb_chunks {where} order by id", params).fetchall()
    if dry_run:
        print(f"{len(rows)} chunks would be embedded with {model}")
        return len(rows)
    done = 0
    for i in range(0, len(rows), batch):
        part = rows[i:i + batch]
        vectors = embeddings.embed_documents([store.embedding_text(r["content"], r["section_path"]) for r in part])
        with conn.cursor() as cur:
            cur.executemany(
                f"update public.kb_chunks set {col} = %s::extensions.vector, embedding_model = %s"
                + (f", {other} = null" if drop_other else "") + " where id = %s",
                [(store.vector_literal(v, dims), model, r["id"]) for r, v in zip(part, vectors)])
        conn.commit()
        done += len(part)
        print(f"{done}/{len(rows)} chunks embedded with {model}")
    return done


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--all", action="store_true", help="re-embed every chunk, not only those from another model")
    ap.add_argument("--drop-other", action="store_true", help="clear the other model's vectors")
    ap.add_argument("--dry-run", action="store_true", help="only count the chunks that would be re-embedded")
    args = ap.parse_args()
    if not args.database_url:
        ap.error("set DATABASE_URL or --database-url")
    os.environ["DATABASE_URL"] = args.database_url

    import psycopg
    from psycopg.rows import dict_row

    from app.assistant import store

    with psycopg.connect(args.database_url, row_factory=dict_row) as conn:
        reembed(conn, store.get_embeddings(), all_chunks=args.all, drop_other=args.drop_other, dry_run=args.dry_run)
    return 0


if __name__ == "__main__":
    import _dotenv                      # services/core/.env, unless already set in the shell

    _dotenv.load()
    sys.exit(main())
