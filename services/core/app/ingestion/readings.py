"""Validate and store meter readings (shared by MQTT, HTTP gateway and CSV paths)."""
from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from psycopg.rows import dict_row


@dataclass
class Reading:
    meter_id: str
    ts: datetime          # timezone-aware; truncated to the minute
    value: float
    quality: str = "raw"


@dataclass
class IngestResult:
    accepted: int = 0
    rejected: int = 0
    duplicates: int = 0
    errors: list[dict] = field(default_factory=list)
    hours_touched: set[datetime] = field(default_factory=set)

    def reject(self, reason: str, **ctx) -> None:
        self.rejected += 1
        if len(self.errors) < 200:
            self.errors.append({"reason": reason, **ctx})


def check_reading(value: float, ts: datetime, max_per_minute: float, *, now: datetime | None = None,
                  late_days: int | None = None) -> str | None:
    """Return a rejection reason, or None when the reading is acceptable."""
    now = now or datetime.now(timezone.utc)
    if value is None or not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
        return "value_not_a_number"
    if value < 0:
        return "negative_value"
    if value > max_per_minute:
        return "value_above_meter_maximum"
    if ts.tzinfo is None:
        return "timestamp_without_timezone"
    if ts > now + timedelta(minutes=5):
        return "timestamp_in_future"
    if late_days is not None and ts < now - timedelta(days=late_days):
        return "older_than_late_window"
    return None


def meter_limits(conn, meter_ids: Iterable[str]) -> dict[str, dict]:
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "select id::text, factory_id::text, max_per_minute, unit, active from public.meters where id = any(%s::uuid[])",
            (list(set(meter_ids)),)).fetchall()
    return {r["id"]: r for r in rows}


def store_readings(conn, readings: list[Reading], result: IngestResult) -> IngestResult:
    """Insert readings, deduplicated on (meter_id, ts). A measured ('raw') value
    replaces an earlier filled/estimated one; repeats of raw data are ignored."""
    if not readings:
        return result
    # dedupe inside the batch, last value wins
    batch: dict[tuple[str, datetime], Reading] = {}
    for r in readings:
        batch[(r.meter_id, r.ts)] = r
    if len(batch) < len(readings):
        result.duplicates += len(readings) - len(batch)
    rows = list(batch.values())
    with conn.cursor() as cur:
        cur.execute("create temporary table if not exists _incoming (meter_id uuid, ts timestamptz, value double precision, "
                    "quality public.reading_quality) on commit drop")
        cur.execute("truncate _incoming")
        with cur.copy("copy _incoming (meter_id, ts, value, quality) from stdin") as cp:
            for r in rows:
                cp.write_row((r.meter_id, r.ts, r.value, r.quality))
        cur.execute(
            """insert into public.readings as t (meter_id, ts, value, quality)
               select meter_id, ts, value, quality from _incoming
               on conflict (meter_id, ts) do update
                 set value = excluded.value, quality = excluded.quality, ingested_at = now()
               where t.quality <> 'raw' and excluded.quality = 'raw'""")
        inserted = cur.rowcount
    result.accepted += inserted
    result.duplicates += len(rows) - inserted
    for r in rows:
        result.hours_touched.add(r.ts.replace(minute=0, second=0, microsecond=0))
    return result


def rollup_touched(conn, factory_id: str, hours: set[datetime]) -> int:
    """Re-run the emissions roll-up for the hours that received data (late data included)."""
    if not hours:
        return 0
    # contiguous ranges keep it to a few calls
    total = 0
    srt = sorted(hours)
    start = prev = srt[0]
    for h in srt[1:] + [None]:
        if h is None or h - prev > timedelta(hours=1):
            row = conn.execute("select public.rollup_hourly(%s, %s, %s)", (start, prev + timedelta(hours=1), factory_id)).fetchone()
            total += list(row.values())[0] if isinstance(row, dict) else row[0]
            if h is not None:
                start = h
        if h is not None:
            prev = h
    return total
