#!/usr/bin/env python3
"""Load BERC time-of-use tariff templates from supabase/seeds/tariff_templates.csv.

    DATABASE_URL=... services/core/.venv/bin/python scripts/load_tariff_templates.py

A team member enters each row from BERC's current published tariff order. Rows
without a source_url or with a missing rate are refused: rates are never guessed.
Columns: name, customer_class, peak_start, peak_end (HH:MM), peak_rate, offpeak_rate
(BDT/kWh), demand_charge (BDT/kW/month), effective_from (YYYY-MM-DD), source_url, entered_by.
"""
from __future__ import annotations

import argparse
import csv
import os
import sys
from pathlib import Path

REQUIRED = ["name", "customer_class", "peak_start", "peak_end", "peak_rate", "offpeak_rate", "effective_from", "source_url"]


def rows(path: Path) -> list[dict]:
    out = []
    with path.open(newline="", encoding="utf-8") as f:
        for i, r in enumerate(csv.DictReader(f), start=2):
            missing = [k for k in REQUIRED if not (r.get(k) or "").strip()]
            if missing:
                raise SystemExit(f"line {i}: missing {', '.join(missing)}; rates are never guessed")
            if not r["source_url"].startswith("https://"):
                raise SystemExit(f"line {i}: source_url must be the https link to the BERC tariff order")
            out.append(r)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--file", type=Path, default=Path(__file__).resolve().parents[1] / "supabase/seeds/tariff_templates.csv")
    args = ap.parse_args()
    data = rows(args.file)
    if not data:
        print("no tariff templates in the file yet (enter them from BERC's tariff order)")
        return 0
    if not args.database_url:
        ap.error("set DATABASE_URL")
    import psycopg

    with psycopg.connect(args.database_url) as c:
        for r in data:
            c.execute(
                """insert into public.tariff_templates (name, customer_class, peak_start, peak_end, peak_rate, offpeak_rate,
                          demand_charge, effective_from, source_url, entered_by)
                   values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                   on conflict (customer_class, effective_from) do update set name = excluded.name,
                     peak_start = excluded.peak_start, peak_end = excluded.peak_end, peak_rate = excluded.peak_rate,
                     offpeak_rate = excluded.offpeak_rate, demand_charge = excluded.demand_charge,
                     source_url = excluded.source_url, entered_by = excluded.entered_by""",
                (r["name"], r["customer_class"], r["peak_start"], r["peak_end"], r["peak_rate"], r["offpeak_rate"],
                 r.get("demand_charge") or 0, r["effective_from"], r["source_url"], r.get("entered_by") or None))
    print(f"loaded {len(data)} tariff templates")
    return 0


if __name__ == "__main__":
    sys.exit(main())
