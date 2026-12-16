"""Monthly bill batch (plan 3: "A monthly job sends all pending bills through the
Message Batches API"). Batches cost half the normal price and finish within 24 hours
(Anthropic) or 48 hours (Gemini).

submit_bills   queued bills -> one batch per provider request limit (Anthropic: Message
               Batches, custom_id = bill id; Gemini: Batch API with inline requests,
               metadata key = bill id, at most ~18 MB of requests per batch); bills
               become 'batched'. Factories past their AI budget are skipped: their
               bills fall back to the regex extractor and go to review. If Gemini
               refuses to create a batch (e.g. a model without Batch API on the free
               tier), the bills are extracted one by one with the same budget guard.
collect        for each submitted batch that has ended: validate each result with
               Pydantic (a failure gets one normal retry call), run the same checks
               as a direct extraction, and store it. Errored or expired requests
               go back to the queue once, then fall back to regex.
"""
from __future__ import annotations

import logging
from datetime import date

from pydantic import ValidationError

from .. import storage
from ..ingestion import bills
from . import client as ai
from .models import provider
from .schemas import BillExtraction

log = logging.getLogger("greenthread.ai.batch")
MAX_PER_BATCH = 10_000
GEMINI_INLINE_BYTES = 18_000_000       # inline batch requests must stay under 20 MB in total
GEMINI_DONE = {"JOB_STATE_SUCCEEDED", "JOB_STATE_PARTIALLY_SUCCEEDED", "JOB_STATE_FAILED", "JOB_STATE_CANCELLED",
               "JOB_STATE_EXPIRED"}


def _ctype(path: str) -> str:
    return {"pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
            "webp": "image/webp"}.get(path.rsplit(".", 1)[-1].lower(), "application/octet-stream")


def _fallback(conn, bill: dict, reason: str) -> None:
    data = storage.get("bills", bill["file_path"])
    ocr = bills.ocr_text(data, _ctype(bill["file_path"]))
    bills.save(conn, bill["id"], bill["factory_id"], bills.regex_extract(ocr), "regex", ocr_chars=len(ocr),
               extra={"batch_fallback": reason})


def _record(conn, prov: str, model: str, provider_batch_id: str, ids: list[str]) -> str:
    bid = conn.execute("""insert into public.ai_batches (provider_batch_id, task, request_count, provider, model)
                          values (%s, 'bill_extraction', %s, %s, %s) returning id::text as id""",
                       (provider_batch_id, len(ids), prov, model)).fetchone()["id"]
    conn.execute("update public.bills set extraction_status = 'batched', batch_id = %s where id = any(%s::uuid[])", (bid, ids))
    return bid


def _one_by_one(conn, items: list[tuple[dict, bytes, str]], reason: str) -> int:
    """Direct extraction for each bill (normal price), checking the budget before each call."""
    for b, data, ctype in items:
        ocr = bills.ocr_text(data, ctype)
        fields = bills.llm_extract(conn, b["factory_id"], data, ctype, ocr, ref=b["id"])
        bills.save(conn, b["id"], b["factory_id"], fields or bills.regex_extract(ocr), "llm" if fields else "regex",
                   ocr_chars=len(ocr), extra={"batch_fallback": reason})
    return len(items)


def submit_bills(conn, client=None) -> dict:
    rows = conn.execute(
        """select id::text as id, factory_id::text as factory_id, file_path from public.bills
            where extraction_status = 'queued' and file_path is not null order by created_at, id limit %s""",
        (MAX_PER_BATCH,)).fetchall()
    if not rows:
        return {"submitted": 0}
    prov = provider()
    model = ai.model_for("bill_extraction", prov)
    items: list[tuple[dict, bytes, str]] = []
    skipped = 0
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
        items.append((b, data, _ctype(b["file_path"])))
    if not items:
        return {"submitted": 0, "fallback": skipped}
    cl = client or ai.get_client(prov)
    if prov == "gemini":
        return {**_submit_gemini(conn, cl, model, items), "fallback": skipped}

    requests = [{"custom_id": b["id"], "params": bills.request(data, ctype, bills.ocr_text(data, ctype)).params()}
                for b, data, ctype in items]
    batch = cl.messages.batches.create(requests=requests)
    bid = _record(conn, "anthropic", model, batch.id, [b["id"] for b, _, _ in items])
    return {"submitted": len(requests), "batch_id": bid, "provider_batch_id": batch.id, "fallback": skipped}


def _submit_gemini(conn, cl, model: str, items: list[tuple[dict, bytes, str]]) -> dict:
    from google.genai import errors, types

    groups: list[list[tuple[dict, object]]] = [[]]
    size = 0
    direct: list[tuple[dict, bytes, str]] = []
    for b, data, ctype in items:
        need = len(data) * 4 // 3 + 64_000              # base64 file + prompt, examples and OCR text
        if need > GEMINI_INLINE_BYTES:
            direct.append((b, data, ctype))             # too large for an inline batch request
            continue
        if size + need > GEMINI_INLINE_BYTES and groups[-1]:
            groups.append([])
            size = 0
        req = bills.request(data, ctype, bills.ocr_text(data, ctype))
        groups[-1].append((b, types.InlinedRequest(contents=ai.gemini_contents([{"role": "user", "content": req.content}]),
                                                   config=ai.gemini_config(req), metadata={"key": b["id"]})))
        size += need
    submitted, batch_ids, provider_ids, one_by_one = 0, [], [], 0
    for group in (g for g in groups if g):
        try:
            job = cl.batches.create(model=model, src=[r for _, r in group],
                                    config={"display_name": f"greenthread-bills-{date.today().isoformat()}"})
        except errors.APIError as e:
            log.warning("Gemini batch not created (%s); extracting %s bills one by one", e, len(group))
            one_by_one += _one_by_one(conn, [next(i for i in items if i[0]["id"] == b["id"]) for b, _ in group],
                                      "gemini_batch_unavailable")
            continue
        batch_ids.append(_record(conn, "gemini", model, job.name, [b["id"] for b, _ in group]))
        provider_ids.append(job.name)
        submitted += len(group)
    if direct:
        one_by_one += _one_by_one(conn, direct, "too_large_for_batch")
    out = {"submitted": submitted, "batch_ids": batch_ids, "provider_batch_ids": provider_ids, "one_by_one": one_by_one}
    if len(batch_ids) == 1:
        out.update(batch_id=batch_ids[0], provider_batch_id=provider_ids[0])
    return out


# ---------------------------------------------------------------------------
# Collect
# ---------------------------------------------------------------------------
def _apply(conn, bill: dict, kind: str, text: str | None, usage, request_id: str | None, model: str, done: dict) -> None:
    """One batch result: kind is succeeded, errored, expired or canceled."""
    if kind == "succeeded":
        outcome = "ok"
        try:
            fields = bills.from_extraction(ai.validate(BillExtraction, text or ""))
        except (ValidationError, ValueError):
            outcome = "invalid_output"
            fields = None
        ai.log_usage(conn, task="bill_extraction", model=model, outcome=outcome, factory_id=bill["factory_id"],
                     usage=usage, batch=True, ref=bill["id"], request_id=request_id)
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


def _gemini_results(job, rows: dict):
    """(bill, kind, text, usage, request_id) for each inline response; matched by the
    metadata key, else by position (requests were sent in created_at, id order)."""
    state = ai._name(job.state)
    if state in ("JOB_STATE_FAILED", "JOB_STATE_CANCELLED", "JOB_STATE_EXPIRED"):
        kind = "canceled" if state == "JOB_STATE_CANCELLED" else "expired" if state == "JOB_STATE_EXPIRED" else "errored"
        for bill in list(rows.values()):
            yield bill, kind, None, None, None
        return
    order = list(rows)
    responses = (getattr(getattr(job, "dest", None), "inlined_responses", None) or [])
    for i, r in enumerate(responses):
        key = (getattr(r, "metadata", None) or {}).get("key") or (order[i] if i < len(order) else None)
        bill = rows.get(key)
        if bill is None:
            continue
        if getattr(r, "error", None) is not None or getattr(r, "response", None) is None:
            yield bill, "errored", None, None, None
            continue
        reply = ai.gemini_reply(r.response)
        # a refused or cut-off reply is not valid output: it gets the one direct retry
        yield bill, "succeeded", reply.text if reply.stop == "ok" else "", reply.usage, reply.request_id


def collect(conn, client=None) -> dict:
    done = {"batches": 0, "approved": 0, "review": 0, "requeued": 0, "fallback": 0}
    for b in conn.execute("""select id::text as id, provider_batch_id, provider, model from public.ai_batches
                              where status = 'submitted' and task = 'bill_extraction' order by submitted_at""").fetchall():
        prov = b["provider"] or "anthropic"
        cl = client or ai.get_client(prov)
        model = b["model"] or ai.model_for("bill_extraction", prov)
        if prov == "gemini":
            job = cl.batches.get(name=b["provider_batch_id"])
            if ai._name(job.state) not in GEMINI_DONE:
                continue
        else:
            status = cl.messages.batches.retrieve(b["provider_batch_id"])
            if status.processing_status != "ended":
                continue
        rows = {r["id"]: r for r in conn.execute(
            """select id::text as id, factory_id::text as factory_id, file_path, extracted from public.bills
                where batch_id = %s and extraction_status = 'batched' order by created_at, id""", (b["id"],)).fetchall()}
        if prov == "gemini":
            results = list(_gemini_results(job, rows))
        else:
            results = []
            for result in cl.messages.batches.results(b["provider_batch_id"]):
                bill = rows.get(result.custom_id)
                if bill is None:
                    continue
                kind = result.result.type
                if kind == "succeeded":
                    msg = result.result.message
                    results.append((bill, kind, ai.response_text(msg), msg.usage, getattr(msg, "id", None)))
                else:
                    results.append((bill, kind, None, None, None))
        for bill, kind, text, usage, rid in results:
            if rows.pop(bill["id"], None) is None:
                continue
            _apply(conn, bill, kind, text, usage, rid, model, done)
        for bill in rows.values():           # no result came back for these
            conn.execute("update public.bills set extraction_status = 'queued', batch_id = null where id = %s", (bill["id"],))
            done["requeued"] += 1
        conn.execute("update public.ai_batches set status = 'collected', collected_at = now() where id = %s", (b["id"],))
        done["batches"] += 1
    return done
