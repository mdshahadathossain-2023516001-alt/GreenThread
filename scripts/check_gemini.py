#!/usr/bin/env python3
"""Live check of the Gemini path against the real API (run by hand, a few times at most).

    services/core/.venv/bin/python scripts/check_gemini.py              # reads services/core/.env
    services/core/.venv/bin/python scripts/check_gemini.py --no-db      # skip the database even if set
    GEMINI_API_KEY=... services/core/.venv/bin/python scripts/check_gemini.py --env-file none

Runs, through the same code the service uses: one bill extraction (fast model, JSON
schema, Pydantic validation), one topic classification, and one question/passage
embedding pair (gemini-embedding-2 at 1,536 dimensions). Prints what came back and
the tokens of each call; costs well under one US cent on a paid key, nothing on the
free tier. Never prints the key.

Settings come from services/core/.env (or --env-file PATH; variables already set in the
shell win). With DATABASE_URL, the calls are logged to ai_usage and priced from ai_model_prices
inside a transaction that is rolled back, so nothing is kept. Without it, usage is
recorded in memory and not priced.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/core"))

BILL = """TITAS GAS TRANSMISSION & DISTRIBUTION PLC
Customer: Demo Knit Composite Ltd   Account: ****0937
Billing period: 01/10/2026 - 31/10/2026
Gas consumed: 3,100 m3   Rate: Tk 30.00/m3
Gas bill amount: Tk 93,000.00
"""


class _Rows:
    def __init__(self, row=None):
        self.row = row

    def fetchone(self):
        return self.row

    def fetchall(self):
        return [self.row] if self.row else []


class MemoryConn:
    """Just enough of a connection for app.ai.client without a database."""

    def __init__(self):
        self.usage: list[dict] = []

    def execute(self, sql: str, params=()):
        if "insert into public.ai_usage" in sql:
            keys = ["factory_id", "user_id", "task", "model", "input_tokens", "output_tokens", "cache_read_tokens",
                    "cache_write_tokens", "cost_usd", "batch", "cached_result", "outcome", "ref", "request_id"]
            row = dict(zip(keys, params))
            row["cost_usd"] = None                  # no price table without a database
            self.usage.append(row)
        if "max(input_per_mtok)" in sql:
            return _Rows({"i": None, "o": None, "r": None})
        return _Rows(None)

    def rollback(self):
        pass


def load_env_file(argv: list[str]) -> str | None:
    """Read KEY=VALUE settings from services/core/.env (or --env-file PATH) into os.environ,
    without overriding variables already set. Returns the file used, or None."""
    path = ROOT / "services/core/.env"
    if "--env-file" in argv:
        arg = argv[argv.index("--env-file") + 1]
        if arg.lower() == "none":
            return None
        path = Path(arg)
    if not path.exists():
        return None
    sys.path.insert(0, str(ROOT / "scripts"))
    from check_env import parse

    for k, v in parse(path)[0].items():
        if v and k not in os.environ:
            os.environ[k] = v
    return str(path)


def main() -> int:
    used = load_env_file(sys.argv[1:])
    if "--no-db" in sys.argv[1:]:
        os.environ.pop("DATABASE_URL", None)
    if used:
        print(f"settings from {used}", file=sys.stderr)
    if not (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")):
        print("GEMINI_API_KEY is not set (in services/core/.env or the shell)", file=sys.stderr)
        return 2
    os.environ["LLM_PROVIDER"] = "gemini"
    os.environ["EMBEDDINGS_PROVIDER"] = "gemini"
    os.environ.pop("BILL_MODEL", None)
    os.environ.pop("TOPIC_MODEL", None)

    from app.ai import client as ai
    from app.ai.schemas import Topics
    from app.assistant import store
    from app.ingestion import bills

    db = os.environ.get("DATABASE_URL")
    if db:
        import psycopg
        from psycopg.rows import dict_row

        try:
            conn = psycopg.connect(db, row_factory=dict_row, connect_timeout=15)
        except psycopg.OperationalError as e:
            print(f"could not connect to DATABASE_URL ({str(e).splitlines()[0]}); fix it, or run with --no-db",
                  file=sys.stderr)
            return 2
    else:
        conn = MemoryConn()
        # prices live in the database (ai_model_prices); without it nothing is priced, so the
        # "no price for model" fallback warning would only mislead here
        import logging

        logging.getLogger("greenthread.ai").setLevel(logging.ERROR)
        print("no database: calls are not priced (prices are in the ai_model_prices table)", file=sys.stderr)

    out: dict = {}
    ok = True
    try:
        try:
            bill = ai.structured_call(conn, bills.request(BILL.encode(), "text/plain", BILL), factory_id=None,
                                      ref="check-gemini-bill")
            out["bill_extraction"] = bill.model_dump()
            ok &= bill.units == 3100 and bill.unit == "m3"
        except ai.AIError as e:
            out["bill_extraction"] = f"FAILED ({e.code}): {e}"
            ok = False
        try:
            t = ai.structured_call(conn, ai.Request(
                task="topic", system=ai.system_blocks("Classify the question into topic tags. Allowed tags: scope1, "
                                                      "scope2, scope3, tariff, dpp. Return at most three tags."),
                content="What are the Scope 2 market-based rules?", schema=Topics, max_tokens=256, effort="low"),
                factory_id=None, ref="check-gemini-topic")
            out["topic"] = t.topics
            ok &= "scope2" in t.topics
        except ai.AIError as e:
            out["topic"] = f"FAILED ({e.code}): {e}"
            ok = False
        try:
            emb = store.get_embeddings()
            q = emb.embed_query("market-based method renewable energy certificates")
            d = emb.embed_documents(["The market-based method uses contractual instruments such as certificates."])[0]
            far = emb.embed_documents(["The canteen serves lunch at noon."])[0]
            near_cos, far_cos = sum(a * b for a, b in zip(q, d)), sum(a * b for a, b in zip(q, far))
            out["embedding"] = {"model": store.spec_of(emb)[0], "dims": len(q),
                                "norm": round(sum(x * x for x in q) ** 0.5, 4),
                                "related_passage_cosine": round(near_cos, 4), "unrelated_passage_cosine": round(far_cos, 4)}
            ok &= len(q) == 1536 and near_cos > far_cos
        except Exception as e:  # noqa: BLE001 - report and continue
            out["embedding"] = f"FAILED: {e}"
            ok = False
        if db:
            out["ai_usage"] = conn.execute(
                """select task, model, outcome, input_tokens, output_tokens, cache_read_tokens, cost_usd::float as cost_usd
                     from public.ai_usage where ref like 'check-gemini-%%' order by id""").fetchall()
        else:
            out["ai_usage"] = [{k: r[k] for k in ("task", "model", "outcome", "input_tokens", "output_tokens",
                                                  "cache_read_tokens", "cost_usd")} for r in conn.usage]
    finally:
        conn.rollback()
        if db:
            conn.close()
    out["result"] = "OK" if ok else "PROBLEMS (see above)"
    print(json.dumps(out, indent=2, ensure_ascii=False, default=str))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
