"""CSV upload: column mapping, unit conversion, local time (Asia/Dhaka) to UTC.

Mapping (JSON sent with the upload):
  timestamp_column   name of the time column (required)
  value_column       name of the energy column (required)
  meter_id           fixed meter for the whole file, or
  meter_column       column holding a meter id or device_id
  unit               unit of the value column: kWh, Wh, MWh, m3, L, ... (default: meter unit)
  timestamp_format   strftime format; default: auto-detect
  timezone           zone of naive timestamps (default: factory timezone)
  cumulative         true if values are register readings (converted to deltas)
  interval_minutes   length of one row; default: detected from the data.
                     Interval energy is spread evenly over its minutes.
"""
from __future__ import annotations

import io
from datetime import datetime, timezone

import pandas as pd
from pydantic import BaseModel, Field, model_validator
from psycopg.rows import dict_row

from .readings import IngestResult, Reading, check_reading, store_readings

UNIT_FACTORS = {
    ("Wh", "kWh"): 1e-3, ("kWh", "kWh"): 1.0, ("MWh", "kWh"): 1e3,
    ("m3", "m3"): 1.0, ("ft3", "m3"): 0.0283168, ("L", "L"): 1.0, ("gal", "L"): 3.78541, ("kg", "kg"): 1.0,
}


class CsvMapping(BaseModel):
    timestamp_column: str
    value_column: str
    meter_id: str | None = None
    meter_column: str | None = None
    unit: str | None = None
    timestamp_format: str | None = None
    timezone: str | None = None
    cumulative: bool = False
    interval_minutes: int | None = Field(default=None, ge=1, le=1440)

    @model_validator(mode="after")
    def _one_meter_source(self):
        if not self.meter_id and not self.meter_column:
            raise ValueError("give meter_id or meter_column")
        return self


def convert(value: float, from_unit: str, to_unit: str) -> float:
    try:
        return value * UNIT_FACTORS[(from_unit, to_unit)]
    except KeyError:
        raise ValueError(f"cannot convert {from_unit} to {to_unit}") from None


def ingest_csv(conn, factory_id: str, data: bytes, mapping: CsvMapping, now: datetime | None = None) -> IngestResult:
    result = IngestResult()
    with conn.cursor(row_factory=dict_row) as cur:
        fac = cur.execute("select timezone from public.factories where id = %s", (factory_id,)).fetchone()
        if not fac:
            raise ValueError("factory not found")
        meters = cur.execute(
            "select id::text, device_id, unit, max_per_minute from public.meters where factory_id = %s and active",
            (factory_id,)).fetchall()
    by_id = {m["id"]: m for m in meters}
    by_device = {m["device_id"]: m for m in meters if m["device_id"]}
    tz = mapping.timezone or fac["timezone"]

    try:
        df = pd.read_csv(io.BytesIO(data), dtype=str, skipinitialspace=True)
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"could not parse CSV: {e}") from e
    for col in [mapping.timestamp_column, mapping.value_column, mapping.meter_column]:
        if col and col not in df.columns:
            raise ValueError(f"column '{col}' not found; columns are {list(df.columns)}")

    df["_row"] = range(2, len(df) + 2)   # 1-based, after the header
    if mapping.meter_id:
        if mapping.meter_id not in by_id:
            raise ValueError("meter_id does not belong to this factory")
        df["_meter"] = mapping.meter_id
    else:
        keys = df[mapping.meter_column].astype(str).str.strip()
        df["_meter"] = keys.map(lambda k: k if k in by_id else (by_device[k]["id"] if k in by_device else None))

    ts = pd.to_datetime(df[mapping.timestamp_column], format=mapping.timestamp_format, errors="coerce")
    if ts.dt.tz is None:
        ts = ts.dt.tz_localize(tz, ambiguous="NaT", nonexistent="NaT")
    df["_ts"] = ts.dt.tz_convert("UTC")
    df["_val"] = pd.to_numeric(df[mapping.value_column].str.replace(",", "", regex=False), errors="coerce")

    readings: list[Reading] = []
    for meter_id, g in df.groupby("_meter", dropna=False):
        if meter_id is None or (isinstance(meter_id, float) and pd.isna(meter_id)):
            for r in g["_row"]:
                result.reject("unknown_meter", row=int(r))
            continue
        meter = by_id[meter_id]
        bad = g["_ts"].isna() | g["_val"].isna()
        for r in g.loc[bad, "_row"]:
            result.reject("unparseable_row", row=int(r))
        g = g.loc[~bad].sort_values("_ts")
        if g.empty:
            continue
        unit = mapping.unit or meter["unit"]
        values = g["_val"].astype(float).map(lambda v: convert(v, unit, meter["unit"]))
        if mapping.cumulative:
            deltas = values.diff()
            for r in g.loc[deltas < 0, "_row"]:
                result.reject("register_went_backwards", row=int(r))
            keep = deltas >= 0
            g, values = g.loc[keep], deltas.loc[keep]
        if g.empty:
            continue
        step = mapping.interval_minutes
        if step is None:
            d = g["_ts"].diff().dropna().dt.total_seconds() / 60
            step = int(round(d.median())) if len(d) else 1
            step = max(1, min(step, 1440))
        for row_no, t, v in zip(g["_row"], g["_ts"], values):
            t = t.to_pydatetime().replace(second=0, microsecond=0)
            per_min = v / step
            reason = check_reading(per_min, t, meter["max_per_minute"], now=now)
            if reason:
                result.reject(reason, row=int(row_no), value=float(v))
                continue
            for k in range(step):
                readings.append(Reading(meter_id, t + pd.Timedelta(minutes=k).to_pytimedelta(), per_min, "raw"))

    store_readings(conn, readings, result)
    return result


def record_run(conn, factory_id: str, kind: str, result: IngestResult, file_path: str | None = None,
               user_id: str | None = None) -> str:
    row = conn.execute(
        "insert into public.ingestion_runs (factory_id, kind, file_path, rows_total, rows_accepted, rows_rejected, errors, created_by) "
        "values (%s, %s, %s, %s, %s, %s, %s::jsonb, %s) returning id::text",
        (factory_id, kind, file_path, result.accepted + result.rejected + result.duplicates, result.accepted,
         result.rejected, __import__("json").dumps(result.errors), user_id)).fetchone()
    return row["id"] if isinstance(row, dict) else row[0]


def utcnow() -> datetime:
    return datetime.now(timezone.utc)
