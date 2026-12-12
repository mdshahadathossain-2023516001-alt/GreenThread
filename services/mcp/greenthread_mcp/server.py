"""GreenThread MCP server: six tools over the existing services, with the same
permissions as the person signed in.

Auth      each request carries the user's Supabase access token (Authorization:
          Bearer). It is verified here (signature and expiry), and every query runs
          as that user (role authenticated + JWT claims), so row-level security
          applies. verify_passport also works without a token.
Least     read-only tools: any member of the factory. Write tools create drafts
privilege only: a bill waiting for review, a draft schedule, a draft passport that
          still needs compliance-officer approval. No tool deletes or publishes.
Logging   every call goes to mcp_tool_calls (user, factory, tool, SHA-256 of the
          input, status, duration). A call for a factory the user does not belong
          to returns "not permitted" and is logged as not_permitted.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import logging
import time
import uuid
from contextlib import contextmanager
from datetime import date, datetime, time as dtime, timedelta
from typing import Annotated, Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field

from app import storage
from app.assistant.auth import as_user, verify_token
from app.db import connection
from app.ingestion import bills
from app.optimize import scheduler

from . import verify as passport_verify

log = logging.getLogger("greenthread.mcp")

INSTRUCTIONS = """GreenThread holds energy, emissions and product carbon passports for garment factories in \
Bangladesh. Every number comes from GreenThread's own calculations (Python and SQL); report them as returned and \
do not recalculate. Tools that change anything only create drafts that a person reviews: bills wait for review, \
schedules are drafts until accepted, passports need compliance-officer approval before anyone can publish them."""

mcp = MCPServer(name="greenthread", title="GreenThread", instructions=INSTRUCTIONS, version="3.0")

READ = ToolAnnotations(read_only_hint=True, destructive_hint=False, idempotent_hint=True, open_world_hint=False)
DRAFT = ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False)

FACTORY_ROLES = None                                   # any member
ENERGY_ROLES = ["factory_admin", "energy_manager"]
PASSPORT_ROLES = ["factory_admin", "merchandiser"]
MAX_BILL_BYTES = 20 * 1024 * 1024
BILL_TYPES = {"application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}


# ---------------------------------------------------------------------------
# Auth, permissions and the call log
# ---------------------------------------------------------------------------
class Refused(ToolError):
    """A refusal with the status it is logged under."""

    def __init__(self, status: str, message: str):
        super().__init__(message)
        self.status = status


def input_hash(tool: str, args: dict) -> str:
    return hashlib.sha256(json.dumps({"tool": tool, **args}, sort_keys=True, default=str).encode()).hexdigest()


def claims_of(ctx: Context | None, required: bool = True) -> dict | None:
    headers = (ctx.headers if ctx is not None else None) or {}
    auth = headers.get("authorization") or headers.get("Authorization")
    if not auth or not auth.lower().startswith("bearer "):
        if required:
            raise Refused("unauthenticated", "sign in: this tool needs your GreenThread access token")
        return None
    try:
        return verify_token(auth[7:].strip())
    except HTTPException as e:
        raise Refused("unauthenticated", "the access token is invalid or has expired") from e


def _uuid(value: str, what: str) -> str:
    try:
        return str(uuid.UUID(str(value)))
    except ValueError as e:
        raise Refused("invalid", f"{what} must be a UUID") from e


def require_member(conn, claims: dict, factory_id: str, roles: list[str] | None) -> None:
    with as_user(conn, claims):
        ok = conn.execute("select public.is_member(%s::uuid, %s::text[]) as ok", (factory_id, roles)).fetchone()["ok"]
    if not ok:
        raise Refused("not_permitted", "not permitted")


@contextmanager
def logged(tool: str, args: dict):
    """Runs a tool body and writes its mcp_tool_calls row afterwards, in its own
    transaction, so refused and failed calls are logged too."""
    rec: dict[str, Any] = {"user_id": None, "factory_id": None, "status": "ok"}
    started = time.monotonic()
    try:
        yield rec
    except Refused as e:
        rec["status"] = e.status
        raise
    except ToolError:
        rec["status"] = "invalid"
        raise
    except Exception as e:  # noqa: BLE001 - logged, then reported without internals
        rec["status"] = "error"
        log.exception("MCP tool %s failed", tool)
        raise ToolError(f"{tool} failed; try again later") from e
    finally:
        try:
            with connection() as conn:
                conn.execute(
                    """insert into public.mcp_tool_calls (user_id, factory_id, tool, input_hash, status, duration_ms)
                       values (%s, %s, %s, %s, %s, %s)""",
                    (rec["user_id"], rec["factory_id"], tool, input_hash(tool, args), rec["status"],
                     int((time.monotonic() - started) * 1000)))
                conn.commit()
        except Exception:  # noqa: BLE001 - never hide the tool's own result behind a logging failure
            log.exception("could not log MCP call to %s", tool)


def _factory(conn, factory_id: str) -> dict:
    row = conn.execute("select id::text as id, name, timezone from public.factories where id = %s", (factory_id,)).fetchone()
    if row is None:
        raise Refused("not_permitted", "not permitted")          # do not reveal whether the factory exists
    return row


# ---------------------------------------------------------------------------
# Output models
# ---------------------------------------------------------------------------
class FactorRef(BaseModel):
    factor_id: str
    kg_co2e_per_unit: float
    unit: str
    source_name: str
    source_url: str | None
    verified: bool


class SourceEmissions(BaseModel):
    energy_source: str
    energy: float
    unit: str
    kg_co2e: float
    t_co2e: float
    metered_share: float | None
    estimated_share: float | None
    simulated_share: float | None
    factors: list[FactorRef]


class EmissionsResult(BaseModel):
    factory_id: str
    month: str
    timezone: str
    period_start: str
    period_end: str
    total_kg_co2e: float
    total_t_co2e: float
    by_source: list[SourceEmissions]
    computed_by: str = "emissions_summary (the same function as GET /api/v1/factories/{id}/emissions?group=source)"


class Alert(BaseModel):
    id: str
    type: str
    start: str
    end: str
    score: float | None
    confidence: float | None
    excess_kwh: float | None
    evidence: dict


class AnomaliesResult(BaseModel):
    line_id: str
    line_name: str
    period_start: str
    period_end: str
    alerts: list[Alert]


class Move(BaseModel):
    name: str
    power_kw: float
    usual_start_at: str
    start_at: str
    end_at: str
    moved: bool


class ScheduleResult(BaseModel):
    schedule_id: str | None
    schedule_status: str
    solver_status: str
    date: str
    reason: str | None
    peak_kw_before: float | None
    peak_kw_after: float | None
    cost_bdt_before: float | None
    cost_bdt_after: float | None
    kg_co2e_before: float | None
    kg_co2e_after: float | None
    # reported separately: a lower peak saves money only where the tariff prices the peak
    peak_reduction_kw: float | None
    saving_bdt: float | None
    moves: list[Move]
    infeasible_jobs: list[str]
    note: str = "Draft plan: an energy manager accepts or rejects it in GreenThread. Deadlines are hard constraints."


class PassportResult(BaseModel):
    passport_id: str
    status: str
    version: int
    created: bool
    kg_co2e_total: float | None
    kg_co2e_per_piece: float | None
    data_quality_score: float | None
    warnings: list[str]
    summary: str
    next_step: str = "A compliance officer must review and approve this draft before it can be published."


class BillResult(BaseModel):
    bill_id: str
    status: str
    utility: str | None
    period_start: str | None
    period_end: str | None
    units: float | None
    unit: str | None
    cost_bdt: float | None
    confidence: float | None
    issues: list[str]
    method: str
    note: str = "Saved as a draft for review: a person checks it before it counts towards emissions."


class VerifyResult(BaseModel):
    valid: bool
    found: bool
    public_slug: str | None = None
    status: str | None = None
    sha256: str | None = None
    computed_sha256: str | None = None
    hash_matches: bool | None = None
    signature_valid: bool | None = None
    signer: str | None = None
    published_at: str | None = None
    superseded: bool | None = None
    reason: str | None = None


def _f(v) -> float | None:
    return None if v is None else float(v)


def _value(fig):
    """A passport figure's value (payload v2 object or v1 number)."""
    return _f(fig.get("value")) if isinstance(fig, dict) else _f(fig)


# ---------------------------------------------------------------------------
# Tools
# ---------------------------------------------------------------------------
@mcp.tool(annotations=READ, structured_output=True)
def calculate_emissions(factory_id: str,
                        month: Annotated[str, Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$", description="Local calendar month, YYYY-MM")],
                        ctx: Context) -> EmissionsResult:
    """Tonnes of CO2e for one factory and month, by energy source, with the emission factors used and their sources.
    Any member of the factory may call it."""
    args = {"factory_id": factory_id, "month": month}
    with logged("calculate_emissions", args) as rec:
        claims = claims_of(ctx)
        rec["user_id"] = claims["sub"]
        fid = _uuid(factory_id, "factory_id")
        with connection() as conn:
            f = _factory(conn, fid)
            rec["factory_id"] = fid
            require_member(conn, claims, fid, FACTORY_ROLES)
            z = ZoneInfo(f["timezone"])
            y, m = (int(x) for x in month.split("-"))
            start = datetime(y, m, 1, tzinfo=z)
            end = datetime(y + (m == 12), m % 12 + 1, 1, tzinfo=z)
            with as_user(conn, claims):
                rows = conn.execute("select * from public.emissions_summary(%s, %s, %s, array['source'])",
                                    (fid, start, end)).fetchall()
                factors = conn.execute(
                    """select distinct e.energy_source::text as energy_source, ef.id::text as factor_id, ef.kg_co2e_per_unit,
                              ef.unit, ef.source_name, ef.source_url, ef.verified
                         from public.emissions_hourly e join public.emission_factors ef on ef.id = e.factor_id
                        where e.factory_id = %s and e.hour >= %s and e.hour < %s""", (fid, start, end)).fetchall()
        by = []
        for r in rows:
            src = str(r["energy_source"])
            by.append(SourceEmissions(
                energy_source=src, energy=float(r["energy"] or 0), unit=r["unit"], kg_co2e=float(r["kg_co2e"] or 0),
                t_co2e=round(float(r["kg_co2e"] or 0) / 1000, 6), metered_share=_f(r["metered_share"]),
                estimated_share=_f(r["estimated_share"]), simulated_share=_f(r["simulated_share"]),
                factors=[FactorRef(factor_id=x["factor_id"], kg_co2e_per_unit=float(x["kg_co2e_per_unit"]), unit=x["unit"],
                                   source_name=x["source_name"], source_url=x["source_url"], verified=x["verified"])
                         for x in factors if x["energy_source"] == src]))
        total = sum(s.kg_co2e for s in by)
        return EmissionsResult(factory_id=fid, month=month, timezone=f["timezone"], period_start=start.isoformat(),
                               period_end=end.isoformat(), total_kg_co2e=total, total_t_co2e=round(total / 1000, 6),
                               by_source=by)


@mcp.tool(annotations=READ, structured_output=True)
def detect_anomalies(line_id: str, start: date | None = None, end: date | None = None,
                     ctx: Context | None = None) -> AnomaliesResult:
    """Anomalies the nightly detectors found on one production line (night load, idle compressors, utility excess,
    load per piece spikes, faults), with their evidence. Dates are local days; the default is the last 30 days.
    Any member of the line's factory may call it."""
    args = {"line_id": line_id, "start": start, "end": end}
    with logged("detect_anomalies", args) as rec:
        claims = claims_of(ctx)
        rec["user_id"] = claims["sub"]
        lid = _uuid(line_id, "line_id")
        with connection() as conn:
            line = conn.execute("select l.id::text as id, l.name, l.factory_id::text as factory_id, f.timezone "
                                "from public.lines l join public.factories f on f.id = l.factory_id where l.id = %s",
                                (lid,)).fetchone()
            if line is None:
                raise Refused("not_permitted", "not permitted")
            rec["factory_id"] = line["factory_id"]
            require_member(conn, claims, line["factory_id"], FACTORY_ROLES)
            z = ZoneInfo(line["timezone"])
            today = datetime.now(z).date()
            d1 = end or today
            d0 = start or (d1 - timedelta(days=30))
            if d0 > d1:
                raise Refused("invalid", "start must be on or before end")
            t0, t1 = datetime.combine(d0, dtime(0), z), datetime.combine(d1 + timedelta(days=1), dtime(0), z)
            with as_user(conn, claims):
                rows = conn.execute(
                    """select id::text as id, kind, start_ts, end_ts, score, excess_kwh, evidence from public.anomalies
                        where line_id = %s and start_ts < %s and end_ts >= %s order by start_ts desc limit 200""",
                    (lid, t1, t0)).fetchall()
        alerts = []
        for r in rows:
            ev = r["evidence"] or {}
            conf = ev.get("confidence", ev.get("probability"))
            alerts.append(Alert(id=r["id"], type=r["kind"], start=r["start_ts"].isoformat(), end=r["end_ts"].isoformat(),
                                score=_f(r["score"]), confidence=_f(conf) if isinstance(conf, (int, float)) else None,
                                excess_kwh=_f(r["excess_kwh"]), evidence=ev))
        return AnomaliesResult(line_id=lid, line_name=line["name"], period_start=d0.isoformat(), period_end=d1.isoformat(),
                               alerts=alerts)


@mcp.tool(annotations=DRAFT, structured_output=True)
def suggest_schedule(factory_id: str, date: date, ctx: Context) -> ScheduleResult:
    """Plan a day's flexible loads to lower the peak while keeping every shipment deadline. Saves a DRAFT plan with
    the peak and cost before and after; nothing changes on the floor until an energy manager accepts it.
    Factory admins and energy managers."""
    args = {"factory_id": factory_id, "date": date}
    with logged("suggest_schedule", args) as rec:
        claims = claims_of(ctx)
        rec["user_id"] = claims["sub"]
        fid = _uuid(factory_id, "factory_id")
        with connection() as conn:
            _factory(conn, fid)
            rec["factory_id"] = fid
            require_member(conn, claims, fid, ENERGY_ROLES)
            plan = scheduler.build_schedule(conn, fid, date)
            sched = None
            if plan.get("schedule_id"):
                sched = conn.execute("select status::text as status, peak_kw_before, peak_kw_after, cost_bdt_before, "
                                     "cost_bdt_after, kg_co2e_before, kg_co2e_after from public.schedules where id = %s",
                                     (plan["schedule_id"],)).fetchone()
            conn.commit()
        s = sched or {}
        return ScheduleResult(
            schedule_id=plan.get("schedule_id"), schedule_status=s.get("status", "none"), solver_status=plan["status"],
            date=plan["date"], reason=plan.get("reason"), peak_kw_before=_f(s.get("peak_kw_before")),
            peak_kw_after=_f(s.get("peak_kw_after")), cost_bdt_before=_f(s.get("cost_bdt_before")),
            cost_bdt_after=_f(s.get("cost_bdt_after")), kg_co2e_before=_f(s.get("kg_co2e_before")),
            kg_co2e_after=_f(s.get("kg_co2e_after")),
            peak_reduction_kw=_f(plan.get("peak_reduction_kw")), saving_bdt=_f(plan.get("saving_bdt")),
            moves=[Move(name=j["name"], power_kw=float(j["power_kw"]), usual_start_at=j["usual_start_at"],
                        start_at=j["start_at"], end_at=j["end_at"], moved=bool(j["moved"])) for j in plan.get("jobs", [])],
            infeasible_jobs=[str(x) for x in plan.get("infeasible_jobs") or []])


@mcp.tool(annotations=DRAFT, structured_output=True)
def generate_passport(order_id: str, ctx: Context) -> PassportResult:
    """Create the DRAFT carbon passport for an order from its allocations (or return the open one). It is never
    published here: a compliance officer must approve it first. Factory admins and merchandisers."""
    args = {"order_id": order_id}
    with logged("generate_passport", args) as rec:
        claims = claims_of(ctx)
        rec["user_id"] = claims["sub"]
        oid = _uuid(order_id, "order_id")
        with connection() as conn:
            o = conn.execute("select factory_id::text as factory_id, po_number from public.orders where id = %s", (oid,)).fetchone()
            if o is None:
                raise Refused("not_permitted", "not permitted")
            rec["factory_id"] = o["factory_id"]
            require_member(conn, claims, o["factory_id"], PASSPORT_ROLES)
            with as_user(conn, claims):
                p = conn.execute("""select id::text as id, status::text as status, version, payload from public.passports
                                     where order_id = %s and status in ('draft', 'in_review', 'approved')
                                     order by version desc limit 1""", (oid,)).fetchone()
                created = p is None
                if created:
                    try:
                        p = conn.execute("select id::text as id, status::text as status, version, payload "
                                         "from public.allocate_order(%s)", (oid,)).fetchone()
                    except Exception as e:  # noqa: BLE001 - e.g. no allocations yet
                        conn.rollback()
                        raise Refused("invalid", f"could not build the passport: {str(e).splitlines()[0][:200]}") from e
            if p["status"] == "published":   # pragma: no cover - allocate_order only writes drafts
                raise Refused("error", "refusing to return a published passport as a draft")
            conn.commit()
        pl = p["payload"] or {}
        em = pl.get("emissions") or {}
        total, per = _value(em.get("kg_co2e_total")), _value(em.get("kg_co2e_per_piece"))
        warnings = [w.get("code") if isinstance(w, dict) else str(w) for w in pl.get("warnings") or []]
        dq = (pl.get("data_quality") or {}).get("score")
        summary = (f"Order {o['po_number']}: {total} kg CO2e in total, {per} kg CO2e per piece"
                   + (f"; data quality {dq}/100" if dq is not None else "") + ". Status: " + p["status"] + ".")
        return PassportResult(passport_id=p["id"], status=p["status"], version=p["version"], created=created,
                              kg_co2e_total=total, kg_co2e_per_piece=per, data_quality_score=_f(dq),
                              warnings=[w for w in warnings if w], summary=summary)


@mcp.tool(annotations=DRAFT, structured_output=True)
def extract_bill(factory_id: str, file_base64: Annotated[str, Field(description="The bill file, base64-encoded")],
                 content_type: Annotated[str, Field(description="application/pdf, image/png, image/jpeg or image/webp")],
                 ctx: Context) -> BillResult:
    """Read a DESCO, DPDC, REB or Titas bill (PDF or photo, Bangla or English): utility, period, units, cost and a
    confidence. The bill is saved as a DRAFT for review; it never counts towards emissions until a person approves it.
    Factory admins and energy managers."""
    args = {"factory_id": factory_id, "content_type": content_type, "file_base64": file_base64}
    with logged("extract_bill", args) as rec:
        claims = claims_of(ctx)
        rec["user_id"] = claims["sub"]
        fid = _uuid(factory_id, "factory_id")
        ext = BILL_TYPES.get(content_type)
        if not ext:
            raise Refused("invalid", "upload a PDF, PNG, JPEG or WebP")
        try:
            data = base64.b64decode(file_base64, validate=True)
        except (binascii.Error, ValueError) as e:
            raise Refused("invalid", "file_base64 is not valid base64") from e
        if not data or len(data) > MAX_BILL_BYTES:
            raise Refused("invalid", "bills are limited to 20 MB")
        with connection() as conn:
            _factory(conn, fid)
            rec["factory_id"] = fid
            require_member(conn, claims, fid, ENERGY_ROLES)
            bid = conn.execute("insert into public.bills (factory_id, uploaded_by) values (%s, %s) returning id::text as id",
                               (fid, claims["sub"])).fetchone()["id"]
            path = f"{fid}/{bid}.{ext}"
            storage.put("bills", path, data, content_type)
            conn.execute("update public.bills set file_path = %s where id = %s", (path, bid))
            out = bills.apply_to_bill(conn, bid, data, content_type, review=True)
            conn.commit()
        fields = out.get("fields") or {}
        return BillResult(bill_id=bid, status=out["status"], utility=fields.get("provider"),
                          period_start=fields.get("period_start"), period_end=fields.get("period_end"),
                          units=_f(fields.get("quantity")), unit=fields.get("unit"), cost_bdt=_f(fields.get("cost_bdt")),
                          confidence=_f(out.get("confidence")), issues=list(out.get("issues") or []), method=out["method"])


@mcp.tool(annotations=READ, structured_output=True)
def verify_passport(passport_id: str | None = None, public_slug: str | None = None,
                    ctx: Context | None = None) -> VerifyResult:
    """Check a published GreenThread passport: recompute its SHA-256 and check the Ed25519 signature. Give the
    passport_id or the public_slug from the QR code. Open to anyone, no sign-in needed."""
    args = {"passport_id": passport_id, "public_slug": public_slug}
    with logged("verify_passport", args) as rec:
        claims = claims_of(ctx, required=False)
        rec["user_id"] = claims["sub"] if claims else None
        if bool(passport_id) == bool(public_slug):
            raise Refused("invalid", "give either passport_id or public_slug")
        with connection() as conn:
            slug = public_slug
            if passport_id:
                row = conn.execute("select public_slug from public.passports where id = %s "
                                   "and status in ('published', 'superseded')", (_uuid(passport_id, "passport_id"),)).fetchone()
                slug = row["public_slug"] if row else None
            p = conn.execute("select public.get_public_passport(%s) as p", (slug,)).fetchone()["p"] if slug else None
        if not p:
            rec["status"] = "not_found"
            return VerifyResult(valid=False, found=False, reason="no published passport with that id or slug")
        if not p.get("public_key"):
            return VerifyResult(valid=False, found=True, public_slug=p["public_slug"], status=p["status"], sha256=p["sha256"],
                                signer=p.get("key_id"), published_at=p.get("published_at"), reason="signing key not found")
        v = passport_verify.verify(p["payload"], p["sha256"], p["signature"], p["public_key"])
        reason = None if v["verified"] else ("the payload does not match its hash" if not v["hash_matches"]
                                             else "the signature does not match")
        return VerifyResult(valid=v["verified"], found=True, public_slug=p["public_slug"], status=p["status"],
                            sha256=p["sha256"], computed_sha256=v["computed_sha256"], hash_matches=v["hash_matches"],
                            signature_valid=v["signature_valid"], signer=p.get("key_id"),
                            published_at=str(p.get("published_at")) if p.get("published_at") else None,
                            superseded=p["status"] == "superseded", reason=reason)
