#!/usr/bin/env python3
"""Simulate two demo factories: a knit composite and a woven factory.

    DATABASE_URL=... services/core/.venv/bin/python scripts/simulate_factory.py [--days 90]

* Knit composite: dyeing, washing and boilers heavy (much gas, wet processing).
  Woven: sewing and finishing heavy (electricity, little gas).
* Hourly load shapes: two shifts (08-16, 16-22), Friday off, a lunch dip at
  13:00, and a night base load. Amplitude and noise are scaled from the UCI
  Steel Industry data when it is available (data/external, as downloaded by
  scripts/pretrain_models.py); otherwise documented defaults are used.
* Faults on known dates, recorded in simulated_events so anomaly detection can
  be checked against them:
    - compressor air leaks with the start times and durations of the four failures
      in the MetroPT-3 failure report (UCI dataset 791), moved to recent dates;
    - machine failures: AI4I 2020 machine-condition rows (failure = 1) written to
      machine_readings on known dates, healthy rows (failure = 0) otherwise.
* Every reading is stored with quality 'simulated', which passports show clearly.
Readings are 15-minute energy values. Re-running replaces the simulated data.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
TZ = ZoneInfo("Asia/Dhaka")
STEP_MIN = 15

KNIT = "f0000000-0000-4000-8000-0000000000c1"
WOVEN = "f0000000-0000-4000-8000-0000000000c2"

# line name, type, peak kW, night base share; meters per line are electricity kWh
FACTORIES = {
    KNIT: {
        "name": "Simulated Knit Composite (demo)", "city": "Narayanganj", "mib_id": "SIM-KNIT-01",
        "lines": [("Knitting 1", "sewing", 85, 0.20), ("Dyeing 1", "washing", 140, 0.25), ("Washing 1", "washing", 95, 0.15),
                  ("Sewing 1", "sewing", 60, 0.06), ("Finishing 1", "finishing", 55, 0.08), ("Utilities", "utility", 70, 0.45)],
        "gas_m3_per_h": 180, "diesel_l_per_h": 6,
        # BERC MT-3 (11 kV); simulated 15-minute peak is about 1,060 kW
        "tariff_class": "MT-3", "sanctioned_load_kw": 1200,
    },
    WOVEN: {
        "name": "Simulated Woven Factory (demo)", "city": "Savar", "mib_id": "SIM-WOVEN-01",
        "lines": [("Cutting 1", "cutting", 45, 0.05), ("Sewing 1", "sewing", 95, 0.05), ("Sewing 2", "sewing", 95, 0.05),
                  ("Sewing 3", "sewing", 90, 0.05), ("Finishing 1", "finishing", 80, 0.08), ("Finishing 2", "finishing", 70, 0.08),
                  ("Utilities", "utility", 50, 0.35)],
        "gas_m3_per_h": 25, "diesel_l_per_h": 4,
        # BERC MT-3 (11 kV); simulated 15-minute peak is about 1,075 kW
        "tariff_class": "MT-3", "sanctioned_load_kw": 1200,
    },
}

# MetroPT-3 failure report (UCI dataset 791): start (local wall clock) and duration.
# 18 Apr 2020 00:00-23:59; 29 May 23:30 - 30 May 06:00; 5 Jun 10:00 - 7 Jun 14:30; 15 Jul 14:30-19:00.
METROPT_FAILURES = [
    ("#1", time(0, 0), timedelta(hours=23, minutes=59)),
    ("#2", time(23, 30), timedelta(hours=6, minutes=30)),
    ("#3", time(10, 0), timedelta(days=2, hours=4, minutes=30)),
    ("#4", time(14, 30), timedelta(hours=4, minutes=30)),
]


def ids(fid: str, kind: str, n: int) -> str:
    """Stable ids per factory: lines 1x, meters 2x, orders ax."""
    prefix = {"line": "1", "meter": "2", "order": "a"}[kind]
    return f"{prefix}{fid[1:8]}-0000-4000-8000-{fid[-2:]}{n:010d}"


def steel_scale(path: Path | None) -> dict:
    """Peak-to-mean ratio and hourly noise of the UCI Steel plant, to scale amplitude and noise."""
    if not path or not path.exists():
        return {"source": "defaults (UCI Steel data not found)", "peak_to_mean": 2.2, "noise_cv": 0.08}
    raw = pd.read_csv(path, encoding="utf-8-sig")
    ts = pd.to_datetime(raw["date"], format="%d/%m/%Y %H:%M")
    s = pd.Series(raw["Usage_kWh"].to_numpy(), index=ts).resample("1h").sum()
    profile = s.groupby([s.index.dayofweek, s.index.hour]).transform("median")
    resid = (s - profile) / profile.replace(0, np.nan)
    return {"source": "UCI Steel Industry Energy Consumption (2018)",
            "peak_to_mean": float(np.clip(s.quantile(0.95) / s.mean(), 1.5, 4.0)),
            "noise_cv": float(np.clip(resid.std(skipna=True), 0.03, 0.25))}


def shape(local: pd.DatetimeIndex) -> np.ndarray:
    """0..1 utilisation: two shifts, lunch dip, ramps, Friday off, Bangladesh holidays off."""
    h = local.hour + local.minute / 60
    u = np.where((h >= 8) & (h < 22), 1.0, 0.0)
    u = np.where((h >= 13) & (h < 14), 0.55, u)          # lunch
    u = np.where((h >= 7.5) & (h < 8), 0.4, u)           # start-up ramp
    u = np.where((h >= 22) & (h < 22.5), 0.35, u)        # shut-down
    sys.path.insert(0, str(ROOT / "services/core"))
    from app.ml.features import bangladesh_holidays

    off = (local.dayofweek == 4) | np.isin(np.array(local.date, dtype=object), list(bangladesh_holidays()))
    return np.where(off, 0.0, u)


def build(fid: str, spec: dict, start: date, days: int, scale: dict, rng: np.random.Generator):
    idx = pd.date_range(datetime.combine(start, time(0), TZ), periods=days * 24 * 60 // STEP_MIN, freq=f"{STEP_MIN}min")
    util = shape(idx)
    hours = STEP_MIN / 60
    amp = scale["peak_to_mean"] / 2.2                      # 2.2 = the default the peaks were set for
    series, production = {}, []
    for n, (name, ltype, peak_kw, base) in enumerate(spec["lines"], start=1):
        noise = rng.normal(1, scale["noise_cv"], len(idx)).clip(0.6, 1.4)
        kw = peak_kw * amp * (base + (1 - base) * util) * noise
        series[("line", n)] = kw * hours
        for d, g in pd.Series(util, index=idx).groupby(idx.date):
            run_h = float((g > 0.3).sum() * hours)
            if run_h < 1 or ltype == "utility":
                continue
            for shift, (a, b) in (("A", (8, 16)), ("B", (16, 22))):
                part = g[(g.index.hour >= a) & (g.index.hour < b)]
                mh = round(float((part > 0.3).sum() * hours) * 8, 2)          # about 8 machines per line
                if mh > 0:
                    production.append((fid, ids(fid, "line", n), d, shift, int(mh * rng.uniform(10, 14)), mh))
    gas = spec["gas_m3_per_h"] * (0.3 + 0.7 * util) * rng.normal(1, scale["noise_cv"], len(idx)).clip(0.6, 1.4) * hours
    diesel = np.where(rng.random(len(idx)) < 0.01, spec["diesel_l_per_h"] * 6, 0.0) * hours  # short grid outages
    series[("gas", 0)] = gas
    series[("diesel", 0)] = diesel
    return idx, series, production


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--days", type=int, default=90)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--steel-csv", type=Path, default=ROOT / "data/external/Steel_industry_data.csv")
    ap.add_argument("--ai4i-csv", type=Path, default=ROOT / "data/external/ai4i2020.csv")
    args = ap.parse_args()
    if not args.database_url:
        ap.error("set DATABASE_URL or --database-url")
    if args.days < 21:
        ap.error("--days must be at least 21 (faults are placed across the window)")
    sys.path.insert(0, str(ROOT / "services/core"))
    import psycopg

    from app.ml import fault

    rng = np.random.default_rng(args.seed)
    scale = steel_scale(args.steel_csv)
    today = datetime.now(TZ).date()
    start = today - timedelta(days=args.days)
    if args.ai4i_csv.exists():
        raw = pd.read_csv(args.ai4i_csv, encoding="utf-8-sig")
        # inject only the condition-driven failure modes (heat dissipation, power, overstrain);
        # tool-wear (TWF) and random (RNF) failures are random by design and no model can foresee them
        predictable = (raw[["HDF", "PWF", "OSF"]].sum(axis=1) > 0) & (raw[["TWF", "RNF"]].sum(axis=1) == 0)
        ai4i = fault.load_ai4i(args.ai4i_csv)
        ai4i_source = "AI4I 2020 Predictive Maintenance (UCI), HDF/PWF/OSF failures"
        healthy, failing = ai4i[ai4i["failure"] == 0], ai4i[predictable.to_numpy()]
    else:
        ai4i, ai4i_source = fault.synthetic(6000, seed=args.seed), "AI4I-style synthetic rows (AI4I CSV not found)"
        healthy, failing = ai4i[ai4i["failure"] == 0], ai4i[ai4i["failure"] == 1]

    summary = {"scale": scale, "factories": {}}
    with psycopg.connect(args.database_url) as conn:
        for fid, spec in FACTORIES.items():
            conn.execute("""insert into public.factories (id, name, country, city, mib_id, timezone, settings)
                            values (%s, %s, 'BD', %s, %s, 'Asia/Dhaka', %s::jsonb) on conflict (id) do nothing""",
                         (fid, spec["name"], spec["city"], spec["mib_id"],
                          json.dumps({"tariff_bdt_per_kwh": None, "working_hours": [8, 22], "simulated": True})))
            conn.execute("update public.factories set tariff_class = %s, sanctioned_load_kw = %s where id = %s",
                         (spec["tariff_class"], spec["sanctioned_load_kw"], fid))
            meters = []
            for n, (name, ltype, *_rest) in enumerate(spec["lines"], start=1):
                conn.execute("insert into public.lines (id, factory_id, name, type) values (%s, %s, %s, %s) on conflict do nothing",
                             (ids(fid, "line", n), fid, name, ltype))
                meters.append((ids(fid, "meter", n), ids(fid, "line", n), f"{name} DB", "grid_electricity", "kWh", ("line", n)))
            util_line = ids(fid, "line", len(spec["lines"]))
            meters.append((ids(fid, "meter", 90), util_line, "Boiler gas", "natural_gas", "m3", ("gas", 0)))
            meters.append((ids(fid, "meter", 91), None, "Diesel generator", "diesel", "L", ("diesel", 0)))
            for mid, lid, name, src, unit, _k in meters:
                conn.execute("""insert into public.meters (id, factory_id, line_id, name, energy_source, unit, max_per_minute)
                                values (%s, %s, %s, %s, %s, %s, 1000) on conflict do nothing""", (mid, fid, lid, name, src, unit))
            # members of the main demo factory get the same roles here (demo users on a real stack)
            conn.execute("""insert into public.factory_members (user_id, factory_id, role, valid_until)
                            select user_id, %s, role, valid_until from public.factory_members
                             where factory_id = 'f0000000-0000-4000-8000-000000000001' on conflict do nothing""", (fid,))

            idx, series, production = build(fid, spec, start, args.days, scale, rng)

            # MetroPT-3 air leaks on the compressor (utility line): the compressor runs loaded
            events = []
            comp_key = ("line", len(spec["lines"]))
            comp_peak = spec["lines"][-1][2]
            for k, (nr, t0, dur) in enumerate(METROPT_FAILURES):
                day = start + timedelta(days=int(args.days * (0.2 + 0.2 * k)))
                s = datetime.combine(day, t0, TZ)
                e = s + dur
                m = (idx >= s) & (idx < e)
                series[comp_key][m] += comp_peak * 0.45 * STEP_MIN / 60
                events.append(("compressor_air_leak", f"MetroPT-3 failure report {nr} (UCI 791)", util_line,
                               ids(fid, "meter", len(spec["lines"])), s, e, {"pattern_start": t0.isoformat(), "duration_h": dur.total_seconds() / 3600}))

            # AI4I machine condition readings: two machines on the first production line, hourly in working hours
            machine_rows = []
            def working_day(d: date) -> date:
                while shape(pd.DatetimeIndex([datetime.combine(d, time(10), TZ)]))[0] == 0:
                    d += timedelta(days=1)          # machines only run (and fail) on working days
                return d

            fail_days = {working_day(start + timedelta(days=int(args.days * f))) for f in (0.35, 0.75)}
            line1_meter = ids(fid, "meter", 1)
            work_hours = [t for t in pd.date_range(idx[0], idx[-1], freq="1h") if shape(pd.DatetimeIndex([t]))[0] > 0.5]
            for t in work_hours:
                bad = t.date() in fail_days and t.hour in (10, 11)
                row = (failing if bad else healthy).sample(1, random_state=int(rng.integers(0, 2**31))).iloc[0]
                machine_rows.append((line1_meter, fid, t.to_pydatetime(), row["type"], float(row["air_temp_k"]),
                                     float(row["process_temp_k"]), float(row["rpm"]), float(row["torque_nm"]),
                                     float(row["tool_wear_min"])))
            for d in sorted(fail_days):
                events.append(("machine_failure", ai4i_source, ids(fid, "line", 1), line1_meter,
                               datetime.combine(d, time(10), TZ), datetime.combine(d, time(12), TZ), {"rows": 2}))

            # orders and production logs (each log row tagged with the order that ran)
            o1, o2 = ids(fid, "order", 1), ids(fid, "order", 2)
            mid = start + timedelta(days=args.days // 2)
            for oid, po, a, b in ((o1, f"SIM-{spec['mib_id']}-PO1", start, mid), (o2, f"SIM-{spec['mib_id']}-PO2", mid + timedelta(days=1), today)):
                conn.execute("""insert into public.orders (id, factory_id, po_number, product, pieces, start_date, end_date)
                                values (%s, %s, %s, %s, %s, %s, %s) on conflict (id) do nothing""",
                             (oid, fid, po, "Simulated demo order", 50000, a, b))

            # replace earlier simulated data for this factory
            meter_ids = [m[0] for m in meters]
            conn.execute("delete from public.readings where meter_id = any(%s::uuid[])", (meter_ids,))
            conn.execute("delete from public.machine_readings where factory_id = %s", (fid,))
            conn.execute("delete from public.simulated_events where factory_id = %s", (fid,))
            conn.execute("delete from public.production_logs where factory_id = %s", (fid,))
            iso = idx.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")
            n_readings = 0
            with conn.cursor() as cur, cur.copy("copy public.readings (meter_id, ts, value, quality) from stdin") as cp:
                for mid_, _lid, _n, _s, _u, key in meters:
                    buf = io.StringIO()
                    for t, v in zip(iso, np.round(series[key], 5)):
                        if v > 0:
                            buf.write(f"{mid_}\t{t}\t{v}\tsimulated\n")
                            n_readings += 1
                    cp.write(buf.getvalue())
            with conn.cursor() as cur:
                cur.executemany("""insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours, order_id)
                                   values (%s, %s, %s, %s, %s, %s, %s)""",
                                [p + ((o1 if p[2] <= mid else o2),) for p in production])
                cur.executemany("""insert into public.machine_readings (meter_id, factory_id, ts, type, air_temp_k, process_temp_k,
                                          rpm, torque_nm, tool_wear_min, quality) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'simulated')""",
                                machine_rows)
                cur.executemany("""insert into public.simulated_events (factory_id, kind, source, line_id, meter_id, start_ts, end_ts, details)
                                   values (%s, %s, %s, %s, %s, %s, %s, %s::jsonb)""",
                                [(fid, k, src, lid, mid_, s, e, json.dumps(d)) for k, src, lid, mid_, s, e, d in events])
            rolled = conn.execute("select public.rollup_hourly(%s, %s, %s)",
                                  (idx[0].to_pydatetime(), (idx[-1] + pd.Timedelta(minutes=STEP_MIN)).to_pydatetime(), fid)).fetchone()[0]
            conn.commit()
            summary["factories"][spec["name"]] = {"id": fid, "readings": n_readings, "production_logs": len(production),
                                                  "machine_readings": len(machine_rows), "emission_rows": rolled,
                                                  "events": [(k, s.isoformat()) for k, _s, _l, _m, s, _e, _d in events]}
    print(json.dumps(summary, indent=2, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
