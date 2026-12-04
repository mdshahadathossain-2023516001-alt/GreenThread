"""Gap filling.

* Gaps up to 60 minutes: linear interpolation between the neighbouring readings.
* Longer gaps (up to 24 h): a seasonal model — the median of the same meter at
  the same weekday-type and minute of day over the previous 4 weeks, scaled to
  the level at the gap edges. Both are stored with quality = 'filled'.
Gaps longer than 24 h are left open (the heartbeat alert covers them).
Only gaps between two existing readings are filled; nothing is extrapolated.
"""
from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np
import pandas as pd
from psycopg.rows import dict_row

from ..config import get_settings
from .readings import IngestResult, Reading, store_readings


def _load(conn, meter_id: str, start: datetime, end: datetime) -> pd.Series:
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "select ts, value from public.readings where meter_id = %s and ts >= %s and ts < %s order by ts",
            (meter_id, start, end)).fetchall()
    if not rows:
        return pd.Series(dtype=float)
    s = pd.Series([r["value"] for r in rows], index=pd.DatetimeIndex([r["ts"] for r in rows]).tz_convert("UTC"))
    return s


def find_gaps(series: pd.Series) -> list[tuple[pd.Timestamp, pd.Timestamp]]:
    """Missing minute ranges [first_missing, last_missing] strictly inside the series."""
    if len(series) < 2:
        return []
    idx = series.index
    diffs = idx[1:] - idx[:-1]
    out = []
    for i in np.nonzero(diffs > pd.Timedelta(minutes=1))[0]:
        out.append((idx[i] + pd.Timedelta(minutes=1), idx[i + 1] - pd.Timedelta(minutes=1)))
    return out


def _seasonal(history: pd.Series, minutes: pd.DatetimeIndex, tz: str) -> np.ndarray:
    hist = history.copy()
    local = hist.index.tz_convert(tz)
    key_hist = pd.Index(list(zip(local.day_of_week == 4, local.hour * 60 + local.minute)))
    med = hist.groupby(key_hist).median()
    lm = minutes.tz_convert(tz)
    keys = list(zip(lm.day_of_week == 4, lm.hour * 60 + lm.minute))
    vals = np.array([med.get(k, np.nan) for k in keys], dtype=float)
    if np.isnan(vals).all():
        return vals
    # fall back to the hour-of-day median where a minute has no history
    by_hour = hist.groupby(local.hour).median()
    for i, t in enumerate(lm):
        if np.isnan(vals[i]):
            vals[i] = by_hour.get(t.hour, np.nan)
    return vals


def fill_meter_gaps(conn, meter_id: str, start: datetime, end: datetime, tz: str = "Asia/Dhaka") -> dict:
    s = get_settings()
    window = _load(conn, meter_id, start, end)
    gaps = find_gaps(window)
    if not gaps:
        return {"interpolated": 0, "model_filled": 0, "left_open": 0}
    history = None
    fills: list[Reading] = []
    stats = {"interpolated": 0, "model_filled": 0, "left_open": 0}
    for g0, g1 in gaps:
        minutes = pd.date_range(g0, g1, freq="1min")
        n = len(minutes)
        before = window[:g0].iloc[-1]
        after = window[g1:].iloc[0]
        if n <= s.interpolate_max_minutes:
            vals = before + (after - before) * (np.arange(1, n + 1) / (n + 1))
            stats["interpolated"] += n
        elif n <= s.model_fill_max_minutes:
            if history is None:
                history = _load(conn, meter_id, start - timedelta(days=28), end)
            vals = _seasonal(history, minutes, tz)
            if np.isnan(vals).any():
                stats["left_open"] += n
                continue
            # scale the profile so its edges meet the observed neighbours
            edge = (before + after) / 2
            prof_edge = (vals[0] + vals[-1]) / 2
            if prof_edge > 0 and edge > 0:
                vals = vals * min(3.0, max(0.33, edge / prof_edge))
            stats["model_filled"] += n
        else:
            stats["left_open"] += n
            continue
        fills.extend(Reading(meter_id, t.to_pydatetime(), float(max(v, 0.0)), "filled") for t, v in zip(minutes, vals))
    store_readings(conn, fills, IngestResult())
    return stats


def fill_factory_gaps(conn, factory_id: str, start: datetime, end: datetime) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        meters = cur.execute(
            "select m.id::text as id, f.timezone from public.meters m join public.factories f on f.id = m.factory_id "
            "where m.factory_id = %s", (factory_id,)).fetchall()
    total = {"interpolated": 0, "model_filled": 0, "left_open": 0}
    for m in meters:
        r = fill_meter_gaps(conn, m["id"], start, end, m["timezone"])
        for k in total:
            total[k] += r[k]
    return total
