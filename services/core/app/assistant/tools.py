"""Factory-data tools for the assistant. Every tool runs as the asking user
(auth.as_user), so row-level security limits it to that user's factory and role."""
from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from .auth import as_user


def _r(x, nd=2):
    return None if x is None else round(float(x), nd)


class EmissionsArgs(BaseModel):
    start: date = Field(description="First local day, YYYY-MM-DD (inclusive)")
    end: date = Field(description="Last local day, YYYY-MM-DD (inclusive)")
    group_by: list[Literal["line", "source", "day", "month"]] = Field(default_factory=list,
                                                                       description="Optional breakdown")


class EnergyPerPieceArgs(BaseModel):
    start: date = Field(description="First local day, YYYY-MM-DD (inclusive)")
    end: date = Field(description="Last local day, YYYY-MM-DD (inclusive)")


class RecommendationsArgs(BaseModel):
    status: Literal["open", "done", "rejected", "all"] = "open"


class OrderArgs(BaseModel):
    order: str = Field(description="Order id or buyer PO number, e.g. PO-2026-0001")


class ScheduleArgs(BaseModel):
    day: date = Field(description="Local day of the plan, YYYY-MM-DD")


def build_tools(conn, user: dict, factory_id: str, tz: str) -> list[StructuredTool]:
    z = ZoneInfo(tz)

    def run(sql: str, args: tuple | dict) -> list[dict]:
        with as_user(conn, user):
            return list(conn.execute(sql, args).fetchall())

    def get_emissions(start: date, end: date, group_by: list[str] | None = None) -> str:
        """Energy use and kg CO2e of this factory between two local days (from emissions_hourly)."""
        t0 = datetime.combine(start, time(0), z)
        t1 = datetime.combine(end + timedelta(days=1), time(0), z)
        totals = run("""select sum(kg_co2e) as kg, sum(energy) filter (where unit = 'kWh') as kwh,
                               sum(energy) filter (where unit = 'm3') as gas_m3, sum(energy) filter (where unit = 'L') as diesel_l
                          from public.emissions_hourly where factory_id = %s and hour >= %s and hour < %s""",
                     (factory_id, t0, t1))[0]
        rows = []
        if group_by:
            groups = list(group_by)
            rows = run("select * from public.emissions_summary(%s, %s, %s, %s)", (factory_id, t0, t1, groups))[:200]
        return json.dumps({
            "source": "emissions_hourly", "factory_id": factory_id, "from": start.isoformat(), "to": end.isoformat(),
            "timezone": tz, "total_kg_co2e": _r(totals["kg"]), "total_t_co2e": _r((totals["kg"] or 0) / 1000, 3),
            "electricity_kwh": _r(totals["kwh"]), "natural_gas_m3": _r(totals["gas_m3"]), "diesel_l": _r(totals["diesel_l"]),
            "breakdown": [{"bucket_start": str(r["bucket_start"]) if r["bucket_start"] else None, "line": r["line_name"],
                           "energy_source": r["energy_source"], "energy": _r(r["energy"]), "unit": r["unit"],
                           "kg_co2e": _r(r["kg_co2e"]), "metered_share": _r(r["metered_share"], 3)} for r in rows],
        }, default=str)

    def get_energy_per_piece(start: date, end: date) -> str:
        """Electricity (kWh) per piece for each production line between two local days, compared with the
        same number of days just before. Use it for questions about kWh per piece, and why it rose or fell."""
        if end < start:
            return json.dumps({"source": "emissions_hourly and production_logs", "error": "end is before start"})
        days = (end - start).days + 1
        prev_start, prev_end = start - timedelta(days=days), start - timedelta(days=1)

        def period(first: date, last: date) -> dict[str | None, dict]:
            t0 = datetime.combine(first, time(0), z)
            t1 = datetime.combine(last + timedelta(days=1), time(0), z)
            rows = run("""with e as (select line_id, sum(energy) as kwh from public.emissions_hourly
                                      where factory_id = %(f)s and unit = 'kWh' and hour >= %(t0)s and hour < %(t1)s
                                      group by line_id),
                               p as (select line_id, sum(pieces) as pieces from public.production_logs
                                      where factory_id = %(f)s and date between %(first)s and %(last)s group by line_id)
                          select l.name as line, e.kwh, p.pieces
                            from e full join p on p.line_id = e.line_id
                            left join public.lines l on l.id = coalesce(e.line_id, p.line_id)""",
                       {"f": factory_id, "t0": t0, "t1": t1, "first": first, "last": last})
            return {r["line"]: r for r in rows}

        now, before = period(start, end), period(prev_start, prev_end)

        def per_piece(r: dict | None) -> float | None:
            return float(r["kwh"]) / float(r["pieces"]) if r and r["kwh"] is not None and r["pieces"] else None

        def side(r: dict | None) -> dict:
            return {"electricity_kwh": _r(r and r["kwh"]), "pieces": int(r["pieces"]) if r and r["pieces"] is not None else None,
                    "kwh_per_piece": _r(per_piece(r), 4)}

        lines, without_pieces = [], []
        for name in sorted({*now, *before}, key=lambda n: (n is None, n or "")):
            a, b = now.get(name), before.get(name)
            if not any(r and r["pieces"] for r in (a, b)):      # e.g. utilities: energy only
                without_pieces.append({"name": name or "Shared / whole factory", "electricity_kwh": _r(a and a["kwh"]),
                                       "electricity_kwh_before": _r(b and b["kwh"])})
                continue
            x, y = per_piece(a), per_piece(b)
            lines.append({"line": name, "period": side(a), "previous_period": side(b),
                          "change_percent": _r((x / y - 1) * 100, 1) if x is not None and y else None})
        lines.sort(key=lambda r: -(r["change_percent"] if r["change_percent"] is not None else float("-inf")))
        note = ("Lines are sorted by change, largest rise first. A garment is counted once on every line it passes, "
                "so pieces must not be added across lines and there is no factory-wide kWh per piece.")
        if not lines:       # nothing logged, or a role that may read energy but not production (compliance officer)
            note = "No production records for these days are visible to this user, so kWh per piece cannot be given."
        return json.dumps({
            "source": "emissions_hourly and production_logs", "from": start.isoformat(), "to": end.isoformat(),
            "compared_with": {"from": prev_start.isoformat(), "to": prev_end.isoformat()}, "timezone": tz,
            "lines": lines, "without_pieces": without_pieces, "note": note})

    def get_recommendations(status: str = "open") -> str:
        """Ranked energy-saving recommendations for this factory."""
        rows = run("""select rank, type, title, status, saving_kwh, saving_bdt, saving_kg_co2e, payback_months, confidence,
                             status_reason
                        from public.recommendations where factory_id = %s and (%s = 'all' or status::text = %s)
                       order by score desc nulls last limit 20""", (factory_id, status, status))
        return json.dumps({"source": "recommendations", "status": status, "recommendations": [
            {**r, "saving_kwh": _r(r["saving_kwh"]), "saving_bdt": _r(r["saving_bdt"]), "saving_kg_co2e": _r(r["saving_kg_co2e"]),
             "payback_months": _r(r["payback_months"], 1), "confidence": _r(r["confidence"])} for r in rows]}, default=str)

    def get_order_footprint(order: str) -> str:
        """Carbon footprint of an order from its latest passport (published if any, else the draft)."""
        rows = run("""select o.po_number, o.product, o.pieces, p.version, p.status::text as status, p.published_at,
                             p.payload -> 'emissions' as emissions, p.payload -> 'energy_by_source' as energy_by_source,
                             p.payload -> 'data_quality' as data_quality, p.payload -> 'period' as period,
                             p.payload ->> 'method_version' as method
                        from public.orders o
                        left join lateral (select * from public.passports p where p.order_id = o.id and p.status <> 'superseded'
                                            order by (p.status = 'published') desc, p.version desc limit 1) p on true
                       where o.factory_id = %s and (o.id::text = %s or lower(o.po_number) = lower(%s))""",
                   (factory_id, order, order))
        if not rows:
            return json.dumps({"source": "passports", "error": "order not found or not visible to you"})
        return json.dumps({"source": "passports", **rows[0]}, default=str)

    def get_schedule(day: date) -> str:
        """The peak-load plan for a local day: before/after peak kW, cost and jobs."""
        rows = run("""select id, date, status::text as status, solver_status, reason, peak_kw_before, peak_kw_after,
                             cost_bdt_before, cost_bdt_after, kg_co2e_before, kg_co2e_after, savings_confirmed, actual_peak_kw
                        from public.schedules where factory_id = %s and date = %s order by created_at desc limit 3""",
                   (factory_id, day))
        out = []
        for s in rows:
            jobs = run("select name, power_kw, start_at, end_at, moved from public.schedule_jobs where schedule_id = %s order by start_at",
                       (s["id"],))
            out.append({**{k: v for k, v in s.items() if k != "id"},
                        "jobs": [{**j, "start_local": j["start_at"].astimezone(z).strftime("%H:%M"),
                                  "end_local": j["end_at"].astimezone(z).strftime("%H:%M")} for j in jobs]})
        return json.dumps({"source": "schedules", "day": day.isoformat(), "plans": out}, default=str)

    return [
        StructuredTool.from_function(get_emissions, name="get_emissions", args_schema=EmissionsArgs),
        StructuredTool.from_function(get_energy_per_piece, name="get_energy_per_piece", args_schema=EnergyPerPieceArgs),
        StructuredTool.from_function(get_recommendations, name="get_recommendations", args_schema=RecommendationsArgs),
        StructuredTool.from_function(get_order_footprint, name="get_order_footprint", args_schema=OrderArgs),
        StructuredTool.from_function(get_schedule, name="get_schedule", args_schema=ScheduleArgs),
    ]
