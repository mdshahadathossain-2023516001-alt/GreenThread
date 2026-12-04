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


class RecommendationsArgs(BaseModel):
    status: Literal["open", "done", "rejected", "all"] = "open"


class OrderArgs(BaseModel):
    order: str = Field(description="Order id or buyer PO number, e.g. PO-2026-0001")


class ScheduleArgs(BaseModel):
    day: date = Field(description="Local day of the plan, YYYY-MM-DD")


def build_tools(conn, user: dict, factory_id: str, tz: str) -> list[StructuredTool]:
    z = ZoneInfo(tz)

    def run(sql: str, args: tuple) -> list[dict]:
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
        StructuredTool.from_function(get_recommendations, name="get_recommendations", args_schema=RecommendationsArgs),
        StructuredTool.from_function(get_order_footprint, name="get_order_footprint", args_schema=OrderArgs),
        StructuredTool.from_function(get_schedule, name="get_schedule", args_schema=ScheduleArgs),
    ]
