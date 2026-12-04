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

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationError
from psycopg.rows import dict_row

from . import storage
from .config import get_settings
from .db import close_pool, connection, get_conn
from .ingestion import bills, gaps
from .ingestion.csv_ingest import CsvMapping, ingest_csv, record_run
from .ingestion.mqtt import MqttSubscriber, handle_messages
from .ingestion.readings import rollup_touched
from .ml import anomalies, forecast, recommendations, registry
from .optimize import scheduler
from .security import require_core_key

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


app = FastAPI(title="GreenThread core", version="0.1.0", lifespan=lifespan)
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
    out = bills.apply_to_bill(conn, b["id"], data, ctype)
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
        result = ingest_csv(conn, factory_id, data, m)
    except ValueError as e:
        raise err(422, "invalid_csv", str(e)) from e
    rolled = rollup_touched(conn, factory_id, result.hours_touched)
    run_id = record_run(conn, factory_id, "csv", result, None, user_id)
    return {"run_id": run_id, "accepted": result.accepted, "rejected": result.rejected, "duplicates": result.duplicates,
            "errors": result.errors[:50], "emission_rows": rolled, "quality": "raw"}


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
                           conn=Depends(get_conn)):
    """Store a bill file, create the bill row and extract it (used when the caller has no Storage access)."""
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
    out = bills.apply_to_bill(conn, bill["id"], data, ctype)
    return {"bill_id": bill["id"], "file_path": path, **out}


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
