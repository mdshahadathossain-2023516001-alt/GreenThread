"""GreenThread core service: ingestion + ML (one FastAPI app in the MVP).

The web app never calls the ML endpoints directly; they are driven by pg_cron
(/jobs/*) and by Next.js server routes for uploads. All endpoints except
/health and the gateway endpoint require the X-Core-Key header.
"""
from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from datetime import date as date_type
from typing import Literal
from uuid import uuid4

import httpx
import psycopg
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from psycopg.rows import dict_row

from . import storage
from .config import get_settings
from .db import close_pool, connection, get_conn
from .ingestion import bills, gaps, tables
from .ingestion.production import ProductionMapping, ingest_production
from .ingestion.csv_ingest import CsvMapping, ingest_csv, record_run
from .ingestion.mqtt import MqttSubscriber, handle_messages
from .ingestion.readings import rollup_touched
from .ml import anomalies, forecast, recommendations, registry
from .optimize import scheduler
from .ai import batch as ai_batch, client as ai_client, passport_text
from .assistant import agent as assistant_agent, auth as assistant_auth, store as kb_store, topics as kb_topics
from .security import MaxBody, require_core_key

log = logging.getLogger("greenthread.core")
logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    if s.sentry_dsn:
        try:
            import sentry_sdk

            sentry_sdk.init(dsn=s.sentry_dsn, traces_sample_rate=0.1)
        except ImportError:
            log.warning("SENTRY_DSN set but sentry-sdk is not installed")
    sub = None
    if s.mqtt_url:
        sub = MqttSubscriber(s.mqtt_url, connection)
        sub.start()
    yield
    if sub:
        sub.stop()
    close_pool()


# no public API pages, and no CORS: only the web server calls this service
app = FastAPI(title="GreenThread core", version="0.1.0", lifespan=lifespan, openapi_url=None)
app.add_middleware(MaxBody)
internal = [Depends(require_core_key)]


def err(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, detail={"code": code, "message": message})


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    detail = exc.detail if isinstance(exc.detail, dict) else {"code": "error", "message": str(exc.detail)}
    return JSONResponse({"error": detail}, status_code=exc.status_code)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    first = exc.errors()[0] if exc.errors() else {}
    return JSONResponse({"error": {"code": "invalid_request", "message": f"{'.'.join(map(str, first.get('loc', [])))}: {first.get('msg', '')}"}},
                        status_code=422)


@app.exception_handler(LookupError)
async def not_found(_: Request, exc: LookupError):
    return JSONResponse({"error": {"code": "not_found", "message": str(exc).strip("'")}}, status_code=404)


@app.exception_handler(psycopg.OperationalError)
async def database_unreachable(_: Request, exc: psycopg.OperationalError):
    log.error("database unavailable: %s", type(exc).__name__)
    return JSONResponse({"error": {"code": "database_unavailable", "message": "the database could not be reached"}}, status_code=503)


@app.exception_handler(Exception)
async def fault(_: Request, exc: Exception):
    """Unforeseen: the traceback goes to the log under a reference the user can pass on."""
    reference = uuid4().hex[:8]
    log.error("fault %s: %s", reference, type(exc).__name__)
    return JSONResponse({"error": {"code": "core_failed", "message": f"the analysis service had a fault while working on this (reference {reference})",
                                   "details": {"reference": reference}}}, status_code=500)


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------
@app.get("/health")
def health(conn=Depends(get_conn)):
    with conn.cursor(row_factory=dict_row) as cur:
        models = cur.execute(
            """select distinct on (kind, factory_id) kind, factory_id::text, version, algorithm, trained_to, test_error, created_at
                 from public.ml_models order by kind, factory_id, created_at desc""").fetchall()
    return {"status": "ok", "time": datetime.now(timezone.utc).isoformat(),
            "models": models, "last_training": max((m["created_at"] for m in models), default=None)}


# ---------------------------------------------------------------------------
# ML endpoints
# ---------------------------------------------------------------------------
class ForecastIn(BaseModel):
    factory_id: str
    horizon: Literal["day", "week"] = "day"


@app.post("/forecast", dependencies=internal)
def post_forecast(body: ForecastIn, conn=Depends(get_conn)):
    return forecast.forecast(conn, body.factory_id, body.horizon, get_settings().min_days_for_factory_model)


class MachineReading(BaseModel):
    meter_id: str
    ts: datetime
    type: Literal["L", "M", "H"] = "M"
    air_temp_k: float = Field(ge=250, le=400)
    process_temp_k: float = Field(ge=250, le=450)
    rpm: float = Field(ge=0, le=10000)
    torque_nm: float = Field(ge=0, le=500)
    tool_wear_min: float = Field(ge=0, le=10000)


class AnomaliesIn(BaseModel):
    factory_id: str
    start: datetime | None = None
    end: datetime | None = None
    machine_readings: list[MachineReading] | None = Field(default=None, max_length=5000)


@app.post("/anomalies", dependencies=internal)
def post_anomalies(body: AnomaliesIn, conn=Depends(get_conn)):
    readings = [r.model_dump() for r in body.machine_readings] if body.machine_readings else None
    return anomalies.detect(conn, body.factory_id, body.start, body.end, machine_readings=readings)


class FactoryIn(BaseModel):
    factory_id: str


@app.post("/recommendations", dependencies=internal)
def post_recommendations(body: FactoryIn, conn=Depends(get_conn)):
    return recommendations.generate(conn, body.factory_id)


class FillGapsIn(BaseModel):
    meter_id: str
    start: datetime
    end: datetime


@app.post("/fill-gaps", dependencies=internal)
def post_fill_gaps(body: FillGapsIn, conn=Depends(get_conn)):
    with conn.cursor(row_factory=dict_row) as cur:
        m = cur.execute("select m.factory_id::text, f.timezone from public.meters m join public.factories f on f.id = m.factory_id "
                        "where m.id = %s", (body.meter_id,)).fetchone()
    if not m:
        raise err(404, "not_found", "meter not found")
    # include neighbours just outside the window so edge gaps can be bridged
    res = gaps.fill_meter_gaps(conn, body.meter_id, body.start - timedelta(minutes=1), body.end + timedelta(minutes=1), m["timezone"])
    conn.execute("select public.rollup_hourly(%s, %s, %s)", (body.start, body.end, m["factory_id"]))
    return res


class ExtractBillIn(BaseModel):
    bill_id: str
    defer: bool = False         # queue for the monthly Message Batches job instead of extracting now


@app.post("/extract-bill", dependencies=internal)
def post_extract_bill(body: ExtractBillIn, conn=Depends(get_conn)):
    with conn.cursor(row_factory=dict_row) as cur:
        b = cur.execute("select id::text, factory_id::text, file_path from public.bills where id = %s", (body.bill_id,)).fetchone()
    if not b:
        raise err(404, "not_found", "bill not found")
    if not b["file_path"]:
        raise err(409, "no_file", "bill has no uploaded file")
    data = storage.get("bills", b["file_path"])
    ctype = "application/pdf" if b["file_path"].lower().endswith(".pdf") else (
        "image/png" if b["file_path"].lower().endswith(".png") else "image/jpeg")
    out = bills.apply_to_bill(conn, b["id"], data, ctype, defer=body.defer)
    return {"bill_id": b["id"], **out}


# ---------------------------------------------------------------------------
# Peak-load scheduler
# ---------------------------------------------------------------------------
class ScheduleIn(BaseModel):
    factory_id: str
    date: date_type | None = None          # local day to plan; default tomorrow
    peak_weight: float = Field(default=1.0, ge=0, le=100)


@app.post("/optimize/schedule", dependencies=internal)
def post_schedule(body: ScheduleIn, conn=Depends(get_conn)):
    """Build the day's plan for one factory and save it as a draft."""
    return scheduler.build_schedule(conn, body.factory_id, body.date, body.peak_weight)


@app.post("/jobs/verify-schedules", dependencies=internal)
def job_verify_schedules(conn=Depends(get_conn)):
    return {"verified": scheduler.verify_schedules(conn)}


# ---------------------------------------------------------------------------
# Compliance assistant
# ---------------------------------------------------------------------------
KB_TYPES = {"application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/html": "html"}
FACTORY_ROLES = ["factory_admin", "energy_manager", "merchandiser", "auditor"]


def _sse(event: str, data) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, default=str, ensure_ascii=False)}\n\n".encode()


@app.post("/assistant/documents", dependencies=internal, status_code=201)
async def post_kb_document(title: str = Form(..., min_length=1, max_length=300),
                           doc_type: Literal["standard", "regulation", "buyer_code", "internal"] = Form("internal"),
                           language: Literal["en", "bn"] = Form("en"), factory_id: str | None = Form(default=None),
                           source_url: str | None = Form(default=None), url: str | None = Form(default=None),
                           topics: str | None = Form(default=None, description="comma-separated topic tags"),
                           year: int | None = Form(default=None, ge=1900, le=2100),
                           file: UploadFile | None = File(default=None),
                           user: dict | None = Depends(assistant_auth.optional_user), conn=Depends(get_conn)):
    """Upload and index a document. A factory_admin adds documents for their factory;
    shared public documents (no factory_id) are added by the platform (core key, no user)."""
    if factory_id:
        if not user:
            raise err(401, "unauthorized", "a factory_admin access token is required")
        if not assistant_auth.is_member(conn, user, factory_id, ["factory_admin"]):
            raise err(403, "forbidden", "only a factory_admin can add documents")
    elif user:
        raise err(403, "forbidden", "only the platform adds shared documents")
    if bool(file) == bool(url):
        raise err(422, "validation_failed", "send a file or a url")
    tags = [t.strip() for t in (topics or "").split(",") if t.strip()]
    unknown = [t for t in tags if t not in kb_topics.TOPICS]
    if unknown:
        raise err(422, "validation_failed", f"unknown topics: {', '.join(unknown)}; use {', '.join(kb_topics.TOPICS)}")
    try:
        if url:
            docs, data, ctype = kb_store.load_url(url)
            source_url = source_url or url
        else:
            data = await file.read()
            ctype = (file.content_type or "").split(";")[0]
            if len(data) > 20 * 1024 * 1024:
                raise err(413, "too_large", "documents are limited to 20 MB")
            if ctype not in KB_TYPES:
                raise err(415, "unsupported_type", "upload a PDF, text, Markdown or HTML file")
            if ctype == "application/pdf":
                docs = kb_store.load_pdf(data, file.filename or title)
            elif ctype == "text/html":
                docs = [kb_store.Document(page_content=kb_store.html_text(data.decode("utf-8", "replace")),
                                          metadata={"source": file.filename})]
            else:
                docs = kb_store.load_text(data, file.filename or title)
        out = kb_store.index_document(conn, factory_id=factory_id, title=title, doc_type=doc_type, language=language,
                                      source_url=source_url, docs=docs, storage_path=None,
                                      uploaded_by=user["sub"] if user else None, topics=tags, year=year)
    except kb_store.NotConfigured as e:
        raise err(503, "not_configured", str(e)) from e
    except (ValueError, httpx.HTTPError) as e:
        raise err(422, "cannot_load", str(e)[:300]) from e
    ext = KB_TYPES.get(ctype, "bin")
    path = f"{factory_id or 'shared'}/{out['document_id']}.{ext}"
    storage.put("kb", path, data, ctype or "application/octet-stream")
    conn.execute("update public.kb_documents set storage_path = %s where id = %s", (path, out["document_id"]))
    return {**out, "storage_path": path}


class AskIn(BaseModel):
    factory_id: str
    question: str = Field(min_length=2, max_length=2000)
    thread_id: str | None = None


@app.post("/assistant/ask", dependencies=internal)
def post_ask(body: AskIn, user: dict = Depends(assistant_auth.current_user)):
    """Question in, answer with citations out, streamed as server-sent events:
    thread, status, sources, tool, token..., done."""
    with connection() as conn:
        if not assistant_auth.is_member(conn, user, body.factory_id, FACTORY_ROLES):
            raise err(404, "not_found", "factory not found")
        factory = conn.execute("select id::text, name, country, timezone from public.factories where id = %s",
                               (body.factory_id,)).fetchone()
        history = []
        if body.thread_id:
            t = conn.execute("select id from public.assistant_threads where id = %s and user_id = %s and factory_id = %s",
                             (body.thread_id, user["sub"], body.factory_id)).fetchone()
            if not t:
                raise err(404, "not_found", "conversation not found")
            history = conn.execute("select role, content from public.assistant_messages where thread_id = %s "
                                   "order by created_at", (body.thread_id,)).fetchall()
    try:
        model = assistant_agent.get_chat_model()
    except kb_store.NotConfigured as e:
        raise err(503, "not_configured", str(e)) from e

    def stream():
        with connection() as conn:
            lang = assistant_agent.language_of(body.question)
            thread_id = body.thread_id or conn.execute(
                "insert into public.assistant_threads (factory_id, user_id, title, language) values (%s, %s, %s, %s) returning id::text",
                (body.factory_id, user["sub"], body.question[:80], lang)).fetchone()["id"]
            conn.execute("insert into public.assistant_messages (thread_id, factory_id, role, content) values (%s, %s, 'user', %s)",
                         (thread_id, body.factory_id, body.question))
            conn.commit()
            yield _sse("thread", {"thread_id": thread_id})
            try:
                for event, data in assistant_agent.run(conn, user, factory, body.question, history, model=model):
                    if event != "answer":
                        yield _sse(event, data)
                        continue
                    words = data["text"].split(" ")
                    for i in range(0, len(words), 8):
                        yield _sse("token", {"text": " ".join(words[i:i + 8]) + (" " if i + 8 < len(words) else "")})
                    msg = conn.execute(
                        """insert into public.assistant_messages (thread_id, factory_id, role, content, citations, tool_calls, not_found)
                           values (%s, %s, 'assistant', %s, %s::jsonb, %s::jsonb, %s) returning id::text""",
                        (thread_id, body.factory_id, data["text"], json.dumps(data["citations"], default=str),
                         json.dumps(data["tool_calls"], default=str), data["not_found"])).fetchone()["id"]
                    conn.execute("update public.assistant_threads set updated_at = now() where id = %s", (thread_id,))
                    conn.commit()
                    yield _sse("done", {**data, "thread_id": thread_id, "message_id": msg})
            except ai_client.BudgetExceeded as e:
                conn.commit()                     # keep the usage row that records the blocked call
                yield _sse("error", {"code": "ai_budget_exceeded", "message": str(e)})
            except ai_client.Busy as e:
                conn.commit()                     # keep the usage rows of the calls that were tried
                log.warning("assistant: no model answered in time (%s)", e)
                yield _sse("error", {"code": "ai_busy", "message": "The AI service is busy. Please try again."})
            except Exception:  # noqa: BLE001 - report, do not leak internals
                conn.rollback()
                reference = uuid4().hex[:8]
                log.exception("assistant failed, reference %s", reference)
                yield _sse("error", {"code": "assistant_failed", "reference": reference,
                                     "message": f"a fault stopped the assistant before it finished this answer (reference {reference})"})

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"cache-control": "no-store", "x-accel-buffering": "no"})


# ---------------------------------------------------------------------------
# Ingestion
# ---------------------------------------------------------------------------
@app.post("/ingest/csv", dependencies=internal)
async def post_ingest_csv(factory_id: str = Form(...), mapping: str = Form(...), file: UploadFile = File(...),
                          user_id: str | None = Form(default=None), conn=Depends(get_conn)):
    try:
        m = CsvMapping.model_validate_json(mapping)
    except ValidationError as e:
        raise err(422, "invalid_mapping", e.errors()[0]["msg"]) from e
    data = await file.read()
    if len(data) > 50 * 1024 * 1024:
        raise err(413, "too_large", "CSV files are limited to 50 MB")
    try:
        result = ingest_csv(conn, factory_id, data, m, filename=file.filename)
    except ValueError as e:
        raise err(422, "invalid_csv", str(e)) from e
    rolled = rollup_touched(conn, factory_id, result.hours_touched)
    run_id = record_run(conn, factory_id, "csv", result, None, user_id)
    return {"run_id": run_id, "accepted": result.accepted, "rejected": result.rejected, "duplicates": result.duplicates,
            "errors": result.errors[:50], "emission_rows": rolled, "quality": "raw"}


@app.post("/ingest/preview", dependencies=internal)
async def post_ingest_preview(file: UploadFile = File(...)):
    """Columns and the first rows of a CSV or Excel file, for the column-mapping screen."""
    data = await file.read()
    if len(data) > 50 * 1024 * 1024:
        raise err(413, "too_large", "files are limited to 50 MB")
    try:
        return tables.preview(data, file.filename)
    except ValueError as e:
        raise err(422, "invalid_file", str(e)) from e


@app.post("/ingest/production", dependencies=internal)
async def post_ingest_production(factory_id: str = Form(...), mapping: str = Form(...), file: UploadFile = File(...),
                                 user_id: str | None = Form(default=None), conn=Depends(get_conn)):
    """Production logs (date, line, shift, pieces, machine-hours, order) from CSV or Excel."""
    try:
        m = ProductionMapping.model_validate_json(mapping)
    except ValidationError as e:
        raise err(422, "invalid_mapping", e.errors()[0]["msg"]) from e
    data = await file.read()
    if len(data) > 50 * 1024 * 1024:
        raise err(413, "too_large", "files are limited to 50 MB")
    try:
        r = ingest_production(conn, factory_id, data, m, filename=file.filename, user_id=user_id)
    except ValueError as e:
        raise err(422, "invalid_file", str(e)) from e
    return {"accepted": r.accepted, "rejected": r.rejected, "errors": r.errors[:50]}


@app.post("/ingest/readings")
async def post_readings(request: Request, authorization: str | None = Header(default=None), conn=Depends(get_conn)):
    """HTTP fallback for gateways: same JSON as MQTT (one message or a list)."""
    if not authorization or not authorization.startswith("Bearer "):
        raise err(401, "unauthorized", "gateway token required")
    try:
        body = await request.json()
    except json.JSONDecodeError as e:
        raise err(400, "invalid_json", "body must be JSON") from e
    messages = body if isinstance(body, list) else [body]
    if len(messages) > 10000:
        raise err(413, "too_many", "at most 10000 readings per request")
    result = handle_messages(conn, authorization[7:], messages)
    if result.errors and result.errors[0]["reason"] == "invalid_or_revoked_token":
        raise err(401, "unauthorized", "invalid or revoked gateway token")
    return {"accepted": result.accepted, "rejected": result.rejected, "duplicates": result.duplicates, "errors": result.errors[:50]}


@app.post("/ingest/bill", dependencies=internal)
async def post_ingest_bill(factory_id: str = Form(...), file: UploadFile = File(...), user_id: str | None = Form(default=None),
                           defer: bool = Form(default=False), conn=Depends(get_conn)):
    """Store a bill file, create the bill row and extract it (used when the caller has no Storage access).
    defer=true queues it for the monthly Message Batches job (half price, within a day of the run)."""
    data = await file.read()
    if len(data) > 20 * 1024 * 1024:
        raise err(413, "too_large", "bills are limited to 20 MB")
    ctype = file.content_type or "application/octet-stream"
    ext = {"application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}.get(ctype)
    if not ext:
        raise err(415, "unsupported_type", "upload a PDF, PNG, JPEG or WebP")
    with conn.cursor(row_factory=dict_row) as cur:
        bill = cur.execute("insert into public.bills (factory_id, uploaded_by) values (%s, %s) returning id::text",
                           (factory_id, user_id)).fetchone()
    path = f"{factory_id}/{bill['id']}.{ext}"
    storage.put("bills", path, data, ctype)
    conn.execute("update public.bills set file_path = %s where id = %s", (path, bill["id"]))
    out = bills.apply_to_bill(conn, bill["id"], data, ctype, defer=defer)
    return {"bill_id": bill["id"], "file_path": path, **out}


@app.post("/jobs/bill-batch/submit", dependencies=internal)
def post_bill_batch_submit(conn=Depends(get_conn)):
    """Monthly: send all queued bills through the Message Batches API."""
    try:
        return ai_batch.submit_bills(conn)
    except ai_client.NotConfigured as e:
        raise err(503, "not_configured", str(e)) from e


@app.post("/jobs/bill-batch/collect", dependencies=internal)
def post_bill_batch_collect(conn=Depends(get_conn)):
    """Hourly: store the results of batches that have ended."""
    try:
        return ai_batch.collect(conn)
    except ai_client.NotConfigured as e:
        raise err(503, "not_configured", str(e)) from e


class PassportTextIn(BaseModel):
    passport_id: str


@app.post("/ai/passport-text", dependencies=internal)
def post_passport_text(body: PassportTextIn, user: dict = Depends(assistant_auth.current_user)):
    """Write the passport's English and Bangla summary (the strong model); kept only when every
    number is in the payload. Factory admins, compliance officers and merchandisers."""
    with connection() as conn:
        p = conn.execute("select factory_id::text as factory_id from public.passports where id = %s",
                         (body.passport_id,)).fetchone()
        if not p or not assistant_auth.is_member(conn, user, p["factory_id"],
                                                 ["factory_admin", "compliance_officer", "merchandiser"]):
            raise err(404, "not_found", "passport not found")
        try:
            out = passport_text.generate(conn, body.passport_id, user["sub"])
        except ai_client.BudgetExceeded as e:
            conn.commit()
            raise err(429, "ai_budget_exceeded", str(e)) from e
        except ai_client.NotConfigured as e:
            raise err(503, "not_configured", str(e)) from e
        except ai_client.AIError as e:
            conn.commit()
            raise err(502, e.code, str(e)) from e
        conn.commit()
        return out


# ---------------------------------------------------------------------------
# Jobs (pg_cron via pg_net)
# ---------------------------------------------------------------------------
def _factories_with_data(conn) -> list[str]:
    rows = conn.execute("select distinct factory_id::text as id from public.emissions_hourly "
                        "where hour > now() - interval '7 days'").fetchall()
    return [r["id"] if isinstance(r, dict) else r[0] for r in rows]


@app.post("/jobs/nightly", dependencies=internal)
def job_nightly():
    """Forecasts, anomalies and recommendations for every active factory (02:00 Asia/Dhaka)."""
    summary = {}
    with connection() as conn:
        fids = _factories_with_data(conn)
    for fid in fids:
        with connection() as conn:
            try:
                f = forecast.forecast(conn, fid, "week", get_settings().min_days_for_factory_model)
                a = anomalies.detect(conn, fid)
                r = recommendations.generate(conn, fid)
                conn.commit()
                summary[fid] = {"forecast_rows": f["rows_written"], "anomalies": a["count"], "recommendations": r["count"]}
                # after the forecasts: tomorrow's peak-load plan, for factories with flexible loads
                s = scheduler.build_schedule(conn, fid)
                conn.commit()
                summary[fid]["schedule"] = s.get("status")
            except Exception as e:  # noqa: BLE001 - one factory must not stop the others
                conn.rollback()
                log.exception("nightly job failed for %s", fid)
                summary[fid] = {"error": str(e)}
    with connection() as conn:
        verified = scheduler.verify_schedules(conn)
        conn.commit()
    return {"factories": summary, "schedules_verified": len(verified)}


@app.post("/jobs/retrain", dependencies=internal)
def job_retrain():
    out = {}
    with connection() as conn:
        # the global model is pre-trained by scripts/pretrain_models.py; only build one here if none exists
        if not forecast._usable(registry.latest(conn, None, "forecast", own_only=True)):
            out["global"] = forecast.train(conn, None)
            conn.commit()
        for fid in _factories_with_data(conn):
            span = conn.execute("select extract(epoch from max(hour) - min(hour)) / 86400 as d from public.emissions_hourly "
                                "where factory_id = %s and basis = 'meter'", (fid,)).fetchone()["d"] or 0
            if float(span) >= get_settings().min_days_for_factory_model:
                out[fid] = forecast.train(conn, fid)
                conn.commit()
    return out


@app.post("/jobs/export-passports", dependencies=internal)
def job_export_passports(conn=Depends(get_conn)):
    """Weekly export of every published/superseded passport to Storage (exports bucket)."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute("select id::text, order_id::text, factory_id::text, version, status::text, payload, sha256, signature, "
                           "key_id, public_slug, published_at from public.passports where status <> 'draft' order by published_at").fetchall()
    body = "\n".join(json.dumps(r, default=str, ensure_ascii=False) for r in rows).encode()
    path = f"passports/{date.today().isoformat()}.jsonl"
    storage.put("exports", path, body, "application/x-ndjson")
    return {"path": path, "passports": len(rows)}
