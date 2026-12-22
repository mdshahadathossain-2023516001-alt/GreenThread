#!/usr/bin/env python3
"""Seed 90 days of synthetic minute readings and production logs for the demo factory.

    DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \\
        services/core/.venv/bin/python scripts/seed_readings.py [--days 90] [--end ISO] [--steel-csv path]

The series ends at the current hour unless --end gives a fixed end (an ISO
timestamp, UTC if it has no offset): the same --end and --seed always give the
same data, which is what tests that check model quality need.

The shapes follow the judges' reference datasets:
  * UCI Steel Industry Energy Consumption: light / medium / maximum load bands by
    hour and weekday. Pass --steel-csv (the UCI "Steel_industry_data.csv") to
    derive the hourly profile from the real data instead of the built-in one.
  * MetroPT-3 (air compressor): loaded/unloaded duty cycles, with a leak that
    keeps the compressor cycling at night for one week.
Plus Bangladesh specifics: Friday weekend, two shifts, load-shedding hours on
the diesel generator, a gas boiler for washing/finishing.

Injected events the ML service should find: compressor night load (days -20..-14),
Sewing 2 left running on Fridays, a washing kWh-per-piece spike (days -9..-7),
and data gaps (short ones get interpolated, one 3-hour gap is ML-filled).

Then it rolls up emissions_hourly, sets allocations for the two demo orders and
prints the allocation check.
"""
from __future__ import annotations

import argparse
import io
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import psycopg

FACTORY = "f0000000-0000-4000-8000-000000000001"
TZ = ZoneInfo("Asia/Dhaka")
L = {  # line ids
    "cutting": "10000000-0000-4000-8000-000000000001",
    "sewing1": "10000000-0000-4000-8000-000000000002",
    "sewing2": "10000000-0000-4000-8000-000000000003",
    "washing": "10000000-0000-4000-8000-000000000004",
    "finishing": "10000000-0000-4000-8000-000000000005",
}
M = {  # meter ids
    "cutting": "20000000-0000-4000-8000-000000000001",
    "sewing1": "20000000-0000-4000-8000-000000000002",
    "sewing2": "20000000-0000-4000-8000-000000000003",
    "washing": "20000000-0000-4000-8000-000000000004",
    "finishing": "20000000-0000-4000-8000-000000000005",
    "compressor": "20000000-0000-4000-8000-000000000006",
    "boiler": "20000000-0000-4000-8000-000000000007",
    "lighting": "20000000-0000-4000-8000-000000000008",
    "diesel": "20000000-0000-4000-8000-000000000009",
}
# idle kW, full-load kW, machines, pieces per machine-hour at full load
LINES = {
    "cutting":   (3.0, 25.0, 6, 55.0),
    "sewing1":   (5.0, 45.0, 40, 3.2),
    "sewing2":   (5.0, 40.0, 36, 3.0),
    "washing":   (8.0, 90.0, 4, 30.0),
    "finishing": (3.0, 30.0, 10, 13.0),
}
ORDERS = {
    "00000000-0000-4000-8000-0000000000a1": {"lines": ["cutting", "sewing1", "finishing"], "share": 0.55},
    "00000000-0000-4000-8000-0000000000a2": {"lines": ["cutting", "sewing2", "washing", "finishing"], "share": 0.45},
}

# Built-in hourly shape (0..1) after the UCI steel load bands: light at night,
# maximum mid-morning and afternoon, a dip at lunch.
DEFAULT_PROFILE = np.array([0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.08, 0.35, 0.85, 1.0, 1.0, 0.95,
                            0.55, 0.9, 1.0, 1.0, 0.85, 0.7, 0.6, 0.55, 0.3, 0.1, 0.06, 0.05])


def steel_profile(path: Path) -> np.ndarray:
    import pandas as pd

    df = pd.read_csv(path)
    ts = pd.to_datetime(df["date"], dayfirst=True)
    prof = df.groupby(ts.dt.hour)["Usage_kWh"].mean().reindex(range(24)).to_numpy()
    prof = (prof - prof.min()) / (prof.max() - prof.min())
    return np.clip(prof, 0.05, 1.0)


def working_mask(local: np.ndarray, profile: np.ndarray) -> np.ndarray:
    """Load fraction 0..1 for each minute (Friday = weekend)."""
    hours = local.hour.to_numpy()
    frac = profile[hours]
    weekday = local.day_of_week.to_numpy()
    frac = np.where(weekday == 4, 0.04, frac)          # Friday off
    frac = np.where(weekday == 5, frac * 0.9, frac)    # Saturday slightly lighter
    return frac


def generate(start: datetime, days: int, rng: np.random.Generator, profile: np.ndarray):
    import pandas as pd

    n = days * 24 * 60
    ts_utc = pd.date_range(start, periods=n, freq="1min", tz="UTC")
    local = ts_utc.tz_convert(TZ)
    load = working_mask(local, profile)
    day_idx = ((ts_utc - ts_utc[0]) // pd.Timedelta(days=1)).to_numpy()
    # daily utilisation varies with order book
    util_day = np.clip(rng.normal(0.85, 0.08, days + 1), 0.55, 1.0)
    util = util_day[day_idx]
    hour = local.hour.to_numpy()
    weekday = local.day_of_week.to_numpy()
    rel_day = day_idx - days  # negative: days before the end

    series: dict[str, np.ndarray] = {}
    for name, (idle, full, _, _) in LINES.items():
        kw = idle + (full - idle) * load * util
        kw *= rng.normal(1.0, 0.04, n)
        series[name] = np.clip(kw, 0, None) / 60.0

    # Sewing 2 left running on Fridays (idle machines rule)
    fri_day = (weekday == 4) & (hour >= 8) & (hour < 18)
    series["sewing2"] = np.where(fri_day, 22.0 / 60 * rng.normal(1, 0.05, n), series["sewing2"])

    # Washing kWh-per-piece spike: energy up 45% on days -9..-7 without more output
    spike = (rel_day >= -9) & (rel_day <= -7)
    series["washing"] = np.where(spike, series["washing"] * 1.45, series["washing"])

    # Compressor (MetroPT-3 style): loaded 30 kW / unloaded 9 kW cycles
    demand = 0.15 + 0.7 * load * util
    leak_week = (rel_day >= -20) & (rel_day <= -14)
    demand = np.where(leak_week & (load < 0.2), 0.55, demand)   # leak keeps it cycling at night
    loaded = rng.random(n) < demand
    series["compressor"] = np.where(loaded, 30.0, 9.0) / 60.0 * rng.normal(1, 0.03, n)

    # Boiler gas (m3/min): follows washing + finishing load
    series["boiler"] = np.clip((0.08 + 0.6 * load * util) * rng.normal(1, 0.05, n), 0, None)

    # Lighting & office: day 15 kW, night 4 kW
    series["lighting"] = np.where((hour >= 7) & (hour < 21) & (weekday != 4), 15.0, 4.0) / 60.0

    # Diesel generator during load shedding: ~2 events a week, 60-150 min, 0.8 L/min
    diesel = np.zeros(n)
    for _ in range(int(days * 2 / 7)):
        s = int(rng.integers(0, n - 200))
        local_h = hour[s]
        if 9 <= local_h <= 20:
            diesel[s:s + int(rng.integers(60, 150))] = 0.8
    series["diesel"] = diesel * rng.normal(1, 0.05, n).clip(0.8, 1.2)

    # Gaps: ~1 short gap (5-40 min) per meter per week, plus one 3-hour gap on Sewing 1
    keep = {k: np.ones(n, dtype=bool) for k in series}
    for k in series:
        for _ in range(days // 7):
            s = int(rng.integers(0, n - 60))
            keep[k][s:s + int(rng.integers(5, 40))] = False
    s = n - 5 * 24 * 60 + 11 * 60   # 5 days before the end, ~11:00 Dhaka
    keep["sewing1"][s:s + 180] = False

    # Production logs per line, day and shift (A 08-16, B 16-20)
    prod_rows = []
    local_dates = local.date
    for name, (idle, full, machines, pph) in LINES.items():
        for shift, (h0, h1) in {"A": (8, 16), "B": (16, 20)}.items():
            m = (hour >= h0) & (hour < h1)
            df = pd.DataFrame({"date": local_dates[m], "load": (load * util)[m]})
            for d, g in df.groupby("date"):
                running = float((g["load"] > 0.2).sum()) / 60.0          # hours the line ran
                if running < 0.5:
                    continue
                avg = float(g["load"][g["load"] > 0.2].mean())
                machine_hours = round(running * machines * min(1.0, avg + 0.1), 2)
                pieces = int(machine_hours * pph * rng.normal(1, 0.05))
                prod_rows.append((FACTORY, L[name], d, shift, max(pieces, 0), machine_hours))

    return ts_utc, series, keep, prod_rows


def copy_readings(conn, ts_utc, series, keep) -> int:
    total = 0
    with conn.cursor() as cur:
        with cur.copy("copy public.readings (meter_id, ts, value, quality) from stdin") as cp:
            iso = ts_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
            for key, values in series.items():
                mid = M[key]
                buf = io.StringIO()
                k = keep[key]
                for t, v in zip(iso[k], np.round(values[k], 5)):
                    buf.write(f"{mid}\t{t}\t{v}\tsimulated\n")   # plan 3: demo data is labelled simulated
                cp.write(buf.getvalue())
                total += int(k.sum())
    return total


def end_hour(value: str | None) -> datetime:
    """--end as an aware UTC datetime on the hour; the current hour when not given."""
    if not value:
        end = datetime.now(timezone.utc)
    else:
        end = datetime.fromisoformat(value.replace("Z", "+00:00"))
        end = end.replace(tzinfo=timezone.utc) if end.tzinfo is None else end.astimezone(timezone.utc)
    return end.replace(minute=0, second=0, microsecond=0)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--days", type=int, default=90)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--end", help="end of the series, ISO timestamp (UTC if no offset; rounded down to the hour). "
                                  "Default: now")
    ap.add_argument("--steel-csv", type=Path, help="UCI Steel_industry_data.csv to shape the daily profile")
    ap.add_argument("--no-fill", action="store_true", help="leave gaps unfilled")
    args = ap.parse_args()
    if not args.database_url:
        ap.error("set DATABASE_URL or --database-url")

    rng = np.random.default_rng(args.seed)
    profile = steel_profile(args.steel_csv) if args.steel_csv else DEFAULT_PROFILE
    try:
        end = end_hour(args.end)
    except ValueError:
        ap.error(f"--end: not an ISO timestamp: {args.end!r}")
    start = end - timedelta(days=args.days)

    print(f"generating {args.days} days from {start:%Y-%m-%d %H:%M} UTC ...")
    ts_utc, series, keep, prod_rows = generate(start, args.days, rng, profile)

    with psycopg.connect(args.database_url) as conn:
        conn.execute("set statement_timeout = 0")
        meter_ids = list(M.values())
        conn.execute("delete from public.readings where meter_id = any(%s) and ts >= %s and ts < %s",
                     (meter_ids, start, end))
        conn.execute("delete from public.production_logs where factory_id = %s", (FACTORY,))
        n = copy_readings(conn, ts_utc, series, keep)
        print(f"readings inserted: {n:,}")

        with conn.cursor() as cur:
            cur.executemany(
                "insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) "
                "values (%s, %s, %s, %s, %s, %s)", prod_rows)
        print(f"production logs: {len(prod_rows):,}")
        conn.execute("insert into public.ingestion_runs (factory_id, kind, rows_total, rows_accepted) values (%s, 'seed', %s, %s)",
                     (FACTORY, n, n))
        conn.commit()

        if not args.no_fill:
            sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "core"))
            from app.ingestion.gaps import fill_factory_gaps  # noqa: E402

            res = fill_factory_gaps(conn, FACTORY, start, end)
            conn.commit()
            print(f"gaps filled: {res['interpolated']:,} interpolated, {res['model_filled']:,} model-filled minutes")

        rows = conn.execute("select public.rollup_hourly(%s, %s, %s)", (start, end, FACTORY)).fetchone()[0]
        print(f"emissions_hourly rows: {rows:,}")

        # allocate the demo orders to a share of their lines' logged machine-hours
        for oid, spec in ORDERS.items():
            o = conn.execute("select start_date, end_date from public.orders where id = %s", (oid,)).fetchone()
            if not o:
                continue
            allocs = []
            for line in spec["lines"]:
                mh = conn.execute(
                    "select coalesce(sum(machine_hours), 0) from public.production_logs "
                    "where line_id = %s and date between %s and %s", (L[line], o[0], o[1])).fetchone()[0]
                if mh > 0:
                    ps = datetime.combine(o[0], datetime.min.time(), TZ).astimezone(timezone.utc)
                    pe = datetime.combine(o[1] + timedelta(days=1), datetime.min.time(), TZ).astimezone(timezone.utc)
                    allocs.append({"line_id": L[line], "period_start": ps.isoformat(), "period_end": pe.isoformat(),
                                   "machine_hours": round(float(mh) * spec["share"], 2)})
            if not allocs:
                # seed.sql dates the orders from today; with an --end in the past they can fall outside the series
                print(f"order {oid[-2:]}: no logged machine-hours between {o[0]} and {o[1]}, not allocated")
                continue
            import json
            conn.execute("select public.set_order_allocations(%s, %s::jsonb)", (oid, json.dumps(allocs)))
            p = conn.execute("select payload -> 'emissions', payload -> 'data_quality' ->> 'score' from public.passports "
                             "where order_id = %s and status = 'draft'", (oid,)).fetchone()
            print(f"order {oid[-2:]}: {p[0]}  quality={p[1]}")
        conn.commit()

        chk = conn.execute(
            "select round(factory_kg::numeric, 1), round(allocated_kg::numeric, 1), round(unallocated_kg::numeric, 1), ok "
            "from public.allocation_check(%s, %s, %s) where bucket = 'total'",
            (FACTORY, end - timedelta(days=31), end)).fetchone()
        print(f"allocation check (last 31 days): factory={chk[0]} kg, orders={chk[1]} kg, unallocated={chk[2]} kg, ok={chk[3]}")

        d = conn.execute("select count(distinct (hour at time zone 'Asia/Dhaka')::date), round(sum(kg_co2e)::numeric / 1000, 1) "
                         "from public.emissions_hourly where factory_id = %s", (FACTORY,)).fetchone()
        print(f"dashboard check: {d[0]} days of emissions, {d[1]} t CO2e")
    return 0


if __name__ == "__main__":
    import _dotenv                      # services/core/.env, unless already set in the shell

    _dotenv.load()
    sys.exit(main())
