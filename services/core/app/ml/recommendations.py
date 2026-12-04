"""Recommendation rule library, scored by forecast saving and payback.

Each rule turns evidence (anomalies, metered energy, production) into an annual
saving in kWh, BDT and kg CO2e with a confidence. Rank score:

    score = saving_bdt x confidence x feedback / (1 + payback_months / 12)

feedback = 0.5 ^ (times this factory rejected the rule); a rule marked done in
the last 90 days is not suggested again.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pandas as pd
from psycopg.rows import dict_row

from . import anomalies, data

GAS_KWH_PER_M3 = 10.5   # energy content of pipeline gas, for kWh-equivalent reporting

RULES = {
    "compressed_air_leak": {"title": "Find and fix compressed-air leaks", "capex_bdt": 50000,
        "description": "The compressor keeps cycling when production is off, which points to leaks in the air "
                       "network. An ultrasonic leak survey and repair of fittings, hoses and drain valves usually "
                       "recovers most of the off-hours load."},
    "idle_machines": {"title": "Switch off idle machines on holidays and after shifts", "capex_bdt": 15000,
        "description": "Production lines draw load when nothing is being made. A shutdown checklist per line "
                       "and timer switches on machine panels remove most of it."},
    "night_lighting": {"title": "Cut lighting and office load outside working hours", "capex_bdt": 20000,
        "description": "Lighting and office circuits stay on at night and on Fridays. Occupancy sensors and a "
                       "closing routine typically halve this load."},
    "process_energy_spike": {"title": "Investigate energy per piece spikes", "capex_bdt": 0,
        "description": "Some days used far more energy per piece than the line's normal. Check batch sizes, "
                       "machine settings and re-work on those days."},
    "boiler_blowdown": {"title": "Recover heat from boiler blowdown and tune combustion", "capex_bdt": 300000,
        "description": "A blowdown heat exchanger and an O2-trim combustion tune-up on the gas boiler commonly "
                       "save 3-5% of boiler gas."},
    "compressor_pressure": {"title": "Lower compressed-air pressure by 1 bar", "capex_bdt": 0,
        "description": "Every 1 bar reduction in compressor set-point saves about 7% of compressor energy. "
                       "Check the highest pressure any machine really needs."},
    "power_factor": {"title": "Check power factor correction", "capex_bdt": 400000,
        "description": "Power factor is not metered yet. Below 0.95 the utility adds a surcharge and cable losses "
                       "rise; an automatic capacitor bank fixes both. Confirm with a one-week logger first."},
}


def _feedback(conn, factory_id: str) -> tuple[dict[str, int], set[str]]:
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            """select type, status::text, count(*) as n, max(status_changed_at) as last
                 from public.recommendations where factory_id = %s and status <> 'open' group by 1, 2""",
            (factory_id,)).fetchall()
    rejected = {r["type"]: r["n"] for r in rows if r["status"] == "rejected"}
    recent_done = {r["type"] for r in rows if r["status"] == "done" and r["last"]
                   and r["last"] > datetime.now(timezone.utc) - timedelta(days=90)}
    return rejected, recent_done


def generate(conn, factory_id: str, window_days: int = 30, persist: bool = True) -> dict:
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(days=window_days)
    f = data.factory(conn, factory_id)
    s = f["settings"] or {}
    tariff = float(s.get("tariff_bdt_per_kwh", 12.0))
    gas_tariff = float(s.get("gas_bdt_per_m3", 30.0))
    today = end.date()
    grid = data.factor(conn, f["country"], "grid_electricity", "kWh", today) or {"kg": 0.0, "id": None}
    gas = data.factor(conn, f["country"], "natural_gas", "m3", today) or {"kg": 0.0, "id": None}
    annual = 365.0 / window_days
    lines = data.lines(conn, factory_id)
    line_types = {lid: l["type"] for lid, l in lines.items()}

    found = anomalies.detect(conn, factory_id, start, end, persist=persist)["events"]
    energy = data.hourly_energy(conn, factory_id, start, end)
    cands: list[dict] = []

    def add(rule, line, kwh, conf, evidence, bdt=None, kg=None):
        if kwh is None or kwh <= 0:
            return
        bdt = kwh * tariff if bdt is None else bdt
        kg = kwh * grid["kg"] if kg is None else kg
        capex = RULES[rule]["capex_bdt"]
        payback = (capex / (bdt / 12)) if bdt > 0 else None
        cands.append({"type": rule, "line_id": None if line in (None, data.SHARED) else line,
                      "saving_kwh": kwh, "saving_bdt": bdt, "saving_kg_co2e": kg, "confidence": conf,
                      "payback_months": payback, "evidence": evidence})

    by_kind: dict[str, list[dict]] = {}
    for e in found:
        by_kind.setdefault(e["kind"], []).append(e)

    for kind, rule, share, conf in [("idle_compressor", "compressed_air_leak", 0.8, 0.75),
                                    ("idle_machines", "idle_machines", 0.9, 0.7),
                                    ("load_per_piece_spike", "process_energy_spike", 0.5, 0.6)]:
        per_line: dict[str, list[dict]] = {}
        for e in by_kind.get(kind, []):
            per_line.setdefault(e["line"], []).append(e)
        for line, evs in per_line.items():
            excess = sum(e["excess_kwh"] or 0 for e in evs)
            add(rule, line, excess * annual * share, conf,
                {"anomaly_kind": kind, "events": len(evs), "excess_kwh_in_window": round(excess, 1),
                 "window_days": window_days, "examples": [e["evidence"] for e in evs[:3]]})

    # night load on production lines (not Friday) also counts as idle machines
    night_prod = [e for e in by_kind.get("night_load", []) if line_types.get(e["line"]) not in (None, "utility")]
    if night_prod and not any(c["type"] == "idle_machines" for c in cands):
        excess = sum(e["excess_kwh"] or 0 for e in night_prod)
        add("idle_machines", None, excess * annual * 0.9, 0.65,
            {"anomaly_kind": "night_load", "events": len(night_prod), "excess_kwh_in_window": round(excess, 1)})

    if not energy.empty:
        elec = energy[energy["unit"] == "kWh"]
        # lighting / shared circuits outside working hours
        shared = elec[elec["line"] == data.SHARED]
        if not shared.empty:
            local = pd.DatetimeIndex(shared["hour"]).tz_convert(f["timezone"])
            h0, h1 = s.get("working_hours", [8, 22])
            off = (local.hour < h0) | (local.hour >= h1) | (local.day_of_week == 4)
            off_kwh = float(shared.loc[off, "energy"].sum())
            total = float(shared["energy"].sum())
            if total > 0 and off_kwh / total > 0.2:
                add("night_lighting", None, off_kwh * 0.5 * annual, 0.6,
                    {"off_hours_kwh_in_window": round(off_kwh, 1), "off_hours_share": round(off_kwh / total, 3)})
        # compressor set-point
        util_lines = [l for l, t in line_types.items() if t == "utility"]
        comp = elec[elec["line"].isin(util_lines)]
        if not comp.empty:
            kwh = float(comp["energy"].sum())
            add("compressor_pressure", util_lines[0], kwh * 0.07 * annual, 0.55,
                {"utility_kwh_in_window": round(kwh, 1), "assumed_saving_share": 0.07})
        # power factor (not metered): ~1% kWh losses + ~1.5% bill surcharge avoided
        grid_kwh = float(elec["energy"].sum())
        if grid_kwh > 0:
            add("power_factor", None, grid_kwh * 0.01 * annual, 0.35,
                {"grid_kwh_in_window": round(grid_kwh, 1), "basis": "power factor not metered; typical values"},
                bdt=grid_kwh * annual * tariff * 0.025)
        # boiler gas
        g = energy[(energy["energy_source"] == "natural_gas") & (energy["unit"] == "m3")]
        if not g.empty:
            m3 = float(g["energy"].sum()) * annual * 0.04
            add("boiler_blowdown", g["line"].iloc[0], m3 * GAS_KWH_PER_M3, 0.5,
                {"gas_m3_in_window": round(float(g["energy"].sum()), 1), "saving_m3_per_year": round(m3, 1),
                 "assumed_saving_share": 0.04, "saving_kwh_is_gas_energy_equivalent": True},
                bdt=m3 * gas_tariff, kg=m3 * gas["kg"])

    rejected, recent_done = _feedback(conn, factory_id)
    out = []
    for c in cands:
        if c["type"] in recent_done:
            continue
        fb = 0.5 ** rejected.get(c["type"], 0)
        pay = c["payback_months"] or 0
        c["score"] = c["saving_bdt"] * c["confidence"] * fb / (1 + pay / 12)
        c["evidence"]["feedback_weight"] = fb
        out.append(c)
    out.sort(key=lambda c: c["score"], reverse=True)
    for i, c in enumerate(out, 1):
        c["rank"] = i

    if persist:
        conn.execute("delete from public.recommendations where factory_id = %s and status = 'open'", (factory_id,))
        with conn.cursor() as cur:
            cur.executemany(
                """insert into public.recommendations (factory_id, line_id, type, title, description, saving_kwh, saving_bdt,
                       saving_kg_co2e, payback_months, confidence, score, rank, evidence)
                   values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)""",
                [(factory_id, c["line_id"], c["type"], RULES[c["type"]]["title"], RULES[c["type"]]["description"],
                  round(c["saving_kwh"], 1), round(c["saving_bdt"]), round(c["saving_kg_co2e"], 1),
                  None if c["payback_months"] is None else round(c["payback_months"], 1), c["confidence"],
                  round(c["score"], 2), c["rank"], json.dumps(c["evidence"], default=str)) for c in out])
    return {"count": len(out), "recommendations": [
        {k: (round(v, 2) if isinstance(v, float) else v) for k, v in c.items() if k != "evidence"}
        | {"title": RULES[c["type"]]["title"]} for c in out]}
