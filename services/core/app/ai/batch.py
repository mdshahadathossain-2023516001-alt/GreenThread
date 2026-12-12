"""Monthly bill batch (plan 3: "A monthly job sends all pending bills through the
Message Batches API"). Batches cost half the normal price and finish within 24 hours.

submit_bills   queued bills -> one batch (custom_id = bill id); bills become 'batched'.
               Factories past their AI budget are skipped: their bills fall back to
               the regex extractor and go to review.
collect        for each submitted batch that has ended: validate each result with
               Pydantic (a failure gets one normal retry call), run the same checks
               as a direct extraction, and store it. Errored or expired requests
               go back to the queue once, then fall back to regex.
"""
from __future__ import annotations

import logging

from pydantic import ValidationError

from .. import storage
from ..ingestion import bills
from . import client as ai
from .schemas import BillExtraction

log = logging.getLogger("greenthread.ai.batch")
MAX_PER_BATCH = 10_000


def _ctype(path: str) -> str:
    return {"pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
            "webp": "image/webp"}.get(path.rsplit(".", 1)[-1].lower(), "application/octet-stream")


def _fallback(conn, bill: dict, reason: str) -> None:
    data = storage.get("bills", bill["file_path"])
    ocr = bills.ocr_text(data, _ctype(bill["file_path"]))
    bills.save(conn, bill["id"], bill["factory_id"], bills.regex_extract(ocr), "regex", ocr_chars=len(ocr),
               extra={"batch_fallback": reason})


def submit_bills(conn, client=None) -> dict:
    rows = conn.execute(
        """select id::text as id, factory_id::text as factory_id, file_path from public.bills
            where extraction_status = 'queued' and file_path is not null order by created_at limit %s""",
        (MAX_PER_BATCH,)).fetchall()
    if not rows:
        return {"submitted": 0}
    model = ai.model_for("bill_extraction")
    requests, sent, skipped = [], [], 0
    blocked: set[str] = set()
    for b in rows:
        if b["factory_id"] in blocked:
            _fallback(conn, b, "ai_budget_exceeded")
            skipped += 1
            continue
        try:
            ai.check_budget(conn, b["factory_id"], task="bill_extraction", model=model, ref=b["id"])
        except ai.BudgetExceeded:
            blocked.add(b["factory_id"])
            _fallback(conn, b, "ai_budget_exceeded")
            skipped += 1
            continue
        data = storage.get("bills", b["file_path"])
        ctype = _ctype(b["file_path"])
        req = bills.request(data, ctype, bills.ocr_text(data, ctype))
        requests.append({"custom_id": b["id"], "params": req.params()})
        sent.append(b["id"])
    if not requests:
        return {"submitted": 0, "fallback": skipped}
    batch = (client or ai.get_client()).messages.batches.create(requests=requests)
    bid = conn.execute("""insert into public.ai_batches (provider_batch_id, task, request_count)
                          values (%s, 'bill_extraction', %s) returning id::text as id""", (batch.id, len(requests))).fetchone()["id"]
    conn.execute("update public.bills set extraction_status = 'batched', batch_id = %s where id = any(%s::uuid[])", (bid, sent))
    return {"submitted": len(sent), "batch_id": bid, "provider_batch_id": batch.id, "fallback": skipped}


def collect(conn, client=None) -> dict:
    cl = client or ai.get_client()
    model = ai.model_for("bill_extraction")
    done = {"batches": 0, "approved": 0, "review": 0, "requeued": 0, "fallback": 0}
    for b in conn.execute("select id::text as id, provider_batch_id from public.ai_batches "
                          "where status = 'submitted' and task = 'bill_extraction'").fetchall():
        status = cl.messages.batches.retrieve(b["provider_batch_id"])
        if status.processing_status != "ended":
            continue
        rows = {r["id"]: r for r in conn.execute(
            """select id::text as id, factory_id::text as factory_id, file_path, extracted from public.bills
                where batch_id = %s and extraction_status = 'batched'""", (b["id"],)).fetchall()}
        for result in cl.messages.batches.results(b["provider_batch_id"]):
            bill = rows.pop(result.custom_id, None)
            if bill is None:
                continue
            kind = result.result.type
            if kind == "succeeded":
                msg = result.result.message
                outcome = "ok"
                try:
                    fields = bills.from_extraction(ai.validate(BillExtraction, ai.response_text(msg)))
                except (ValidationError, ValueError):
                    outcome = "invalid_output"
                    fields = None
                ai.log_usage(conn, task="bill_extraction", model=model, outcome=outcome, factory_id=bill["factory_id"],
                             usage=msg.usage, batch=True, ref=bill["id"], request_id=getattr(msg, "id", None))
                if fields is None:
                    # one normal retry for a reply that failed validation
                    data = storage.get("bills", bill["file_path"])
                    ctype = _ctype(bill["file_path"])
                    ocr = bills.ocr_text(data, ctype)
                    fields = bills.llm_extract(conn, bill["factory_id"], data, ctype, ocr, ref=bill["id"])
                    method = "llm" if fields else "regex"
                    fields = fields or bills.regex_extract(ocr)
                else:
                    method = "llm_batch"
                out = bills.save(conn, bill["id"], bill["factory_id"], fields, method, extra={"model": model})
                done["approved" if out["status"] == "approved" else "review"] += 1
            elif kind in ("errored", "expired", "canceled") and not (bill["extracted"] or {}).get("batch_retry"):
                conn.execute("""update public.bills set extraction_status = 'queued', batch_id = null,
                                       extracted = extracted || '{"batch_retry": true}'::jsonb where id = %s""", (bill["id"],))
                done["requeued"] += 1
            else:
                _fallback(conn, bill, f"batch_{kind}")
                done["fallback"] += 1
        for bill in rows.values():           # no result came back for these
            conn.execute("update public.bills set extraction_status = 'queued', batch_id = null where id = %s", (bill["id"],))
            done["requeued"] += 1
        conn.execute("update public.ai_batches set status = 'collected', collected_at = now() where id = %s", (b["id"],))
        done["batches"] += 1
    return done
