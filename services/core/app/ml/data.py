"""Data access for the ML service (hourly frames per line)."""
from __future__ import annotations

from datetime import datetime

import pandas as pd
from psycopg.rows import dict_row

SHARED = "shared"   # key for meters without a line (null line_id)


def factory(conn, factory_id: str) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        f = cur.execute("select id::text, name, country, timezone, settings from public.factories where id = %s",
                        (factory_id,)).fetchone()
    if not f:
        raise LookupError("factory not found")
    return f


def lines(conn, factory_id: str) -> dict[str, dict]:
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute("select id::text, name, type::text from public.lines where factory_id = %s", (factory_id,)).fetchall()
    return {r["id"]: r for r in rows}


def hourly_kwh(conn, factory_id: str, start: datetime, end: datetime) -> pd.DataFrame:
    """Electricity per line per hour (kWh, meter basis). Columns: line, hour, kwh, filled_share."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            """select coalesce(line_id::text, %s) as line, hour, sum(energy) as kwh,
                      sum(energy_filled + energy_estimated) / nullif(sum(energy), 0) as filled_share
                 from public.emissions_hourly
                where factory_id = %s and unit = 'kWh' and basis = 'meter' and hour >= %s and hour < %s
                group by 1, 2 order by 1, 2""",
            (SHARED, factory_id, start, end)).fetchall()
    df = pd.DataFrame(rows, columns=["line", "hour", "kwh", "filled_share"])
    if not df.empty:
        df["hour"] = pd.to_datetime(df["hour"], utc=True)
        df["kwh"] = df["kwh"].astype(float)
        df["filled_share"] = df["filled_share"].astype(float).fillna(0)
    return df


def hourly_energy(conn, factory_id: str, start: datetime, end: datetime) -> pd.DataFrame:
    """All sources per line per hour. Columns: line, hour, energy_source, unit, energy, kg_co2e."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            """select coalesce(line_id::text, %s) as line, hour, energy_source::text, unit,
                      sum(energy) as energy, sum(kg_co2e) as kg_co2e
                 from public.emissions_hourly
                where factory_id = %s and hour >= %s and hour < %s
                group by 1, 2, 3, 4""",
            (SHARED, factory_id, start, end)).fetchall()
    df = pd.DataFrame(rows, columns=["line", "hour", "energy_source", "unit", "energy", "kg_co2e"])
    if not df.empty:
        df["hour"] = pd.to_datetime(df["hour"], utc=True)
        df[["energy", "kg_co2e"]] = df[["energy", "kg_co2e"]].astype(float)
    return df


def production_daily(conn, factory_id: str, start_date, end_date) -> pd.DataFrame:
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            """select line_id::text as line, date, sum(pieces) as pieces, sum(machine_hours) as machine_hours
                 from public.production_logs where factory_id = %s and date between %s and %s group by 1, 2""",
            (factory_id, start_date, end_date)).fetchall()
    df = pd.DataFrame(rows, columns=["line", "date", "pieces", "machine_hours"])
    if not df.empty:
        df["date"] = pd.to_datetime(df["date"]).dt.date
        df[["pieces", "machine_hours"]] = df[["pieces", "machine_hours"]].astype(float)
    return df


def factor(conn, country: str, source: str, unit: str, day) -> dict | None:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute("select id::text, kg_co2e_per_unit::float as kg from public.factor_for(%s, %s, %s, %s) where id is not null",
                           (country, source, unit, day)).fetchone()
