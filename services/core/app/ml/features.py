"""One Pandas feature pipeline for every model (forecast, anomalies, scheduler).

    raw readings ─▶ emissions_hourly ─▶ load_inputs() ─▶ build() ─▶ one row per line per hour

build() resamples each line to a full hourly index (missing hours are kept and
flagged), then adds calendar, production and history features. The returned
frame carries FEATURE_VERSION, which is saved with each model so a model is
never served with features it was not trained on.

Feature sets
  DAY_AHEAD   only values known 24 h before the target hour (forecasting)
  ALL         adds lag_1 and roll_24, for nowcasting and anomaly evidence
"""
from __future__ import annotations

import csv
import warnings
from datetime import date, datetime, timedelta
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd

from . import data

FEATURE_VERSION = "gt-feat-1.0"

# line kinds shared by every factory (and the pre-training data, "other")
LINE_KINDS = {"cutting": 0, "sewing": 1, "washing": 2, "finishing": 3, "utility": 4, "shared": 5, "other": 6}

CALENDAR = ["hour", "week_pos", "is_rest_day", "is_holiday", "shift"]
DAY_AHEAD = CALENDAR + ["line_kind", "pieces_planned", "lag_24", "lag_168", "roll_24_lag24", "same_hour_7d", "same_hour_rest"]
ALL = DAY_AHEAD + ["lag_1", "roll_24"]
# history features divided by the line's level so one pooled model fits lines of any size
SCALED = ["lag_1", "lag_24", "lag_168", "roll_24", "roll_24_lag24", "same_hour_7d", "same_hour_rest"]

HOLIDAYS_CSV = Path(__file__).with_name("holidays.csv")


@lru_cache(maxsize=1)
def bangladesh_holidays() -> frozenset[date]:
    with HOLIDAYS_CSV.open(encoding="utf-8") as f:
        return frozenset(date.fromisoformat(r["date"]) for r in csv.DictReader(f))


def shift_of(local_hour: np.ndarray) -> np.ndarray:
    """0 = off, 1 = day shift (08-16), 2 = evening shift (16-22)."""
    return np.select([(local_hour >= 8) & (local_hour < 16), (local_hour >= 16) & (local_hour < 22)], [1, 2], 0)


def load_inputs(conn, factory_id: str, start: datetime, end: datetime, chunk_days: int = 14) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Hourly electricity per line and daily production, read in date chunks."""
    parts, t = [], start
    while t < end:
        t2 = min(t + timedelta(days=chunk_days), end)
        parts.append(data.hourly_kwh(conn, factory_id, t, t2))
        t = t2
    parts = [p for p in parts if not p.empty]
    hourly = pd.concat(parts, ignore_index=True) if parts else pd.DataFrame(columns=["line", "hour", "kwh", "filled_share"])
    prod = data.production_daily(conn, factory_id, (start - timedelta(days=8)).date(), (end + timedelta(days=1)).date())
    return hourly, prod


def _pieces_planned(local: pd.DatetimeIndex, line: str, prod: pd.DataFrame) -> np.ndarray:
    """Pieces logged (or planned) for that day; the same weekday last week when the day has no log yet.
    Lines without their own log (utilities, shared loads) use the factory total."""
    if prod.empty:
        return np.full(len(local), np.nan)
    own = prod[prod["line"] == line]
    series = (own if not own.empty else prod).groupby("date")["pieces"].sum()
    days = local.date
    out = np.array([series.get(d, np.nan) for d in days], dtype=float)
    miss = np.isnan(out)
    if miss.any():
        lw = np.array([series.get(d - timedelta(days=7), np.nan) for d in days[miss]], dtype=float)
        out[miss] = lw
    return out


def build(hourly: pd.DataFrame, prod: pd.DataFrame, tz: str, *, line_kinds: dict[str, str] | None = None,
          rest_weekday: int = 4, holidays: frozenset[date] | None = None, until: datetime | None = None,
          horizon_hours: int = 0) -> pd.DataFrame:
    """Feature frame: one row per line per hour.

    until/horizon_hours: forecast origin and number of future hours to append.
    Values at or after `until` are hidden from every feature, so a forecast
    never sees the hours it predicts (kwh keeps actuals when they exist, for backtests).
    """
    holidays = bangladesh_holidays() if holidays is None else holidays
    line_kinds = line_kinds or {}
    frames = []
    for line, g in hourly.groupby("line"):
        s = g.groupby("hour")["kwh"].sum().sort_index()
        s.index = pd.DatetimeIndex(s.index).tz_convert("UTC")
        origin = pd.Timestamp(until).tz_convert("UTC") if until is not None else s.index.max() + pd.Timedelta(hours=1)
        last = origin + pd.Timedelta(hours=horizon_hours - 1) if horizon_hours else s.index.max()
        idx = pd.date_range(s.index.min(), last, freq="1h")
        s = s.reindex(idx)
        known = s.where(idx < origin)
        local = idx.tz_convert(tz)

        df = pd.DataFrame({"line": line, "hour_ts": idx, "kwh": s.to_numpy(dtype=float)})
        df["missing"] = (np.isnan(df["kwh"]) & (idx < origin)).astype(int)
        df["hour"] = local.hour
        df["week_pos"] = (local.day_of_week - rest_weekday) % 7          # 0 = weekly rest day
        df["is_rest_day"] = (local.day_of_week == rest_weekday).astype(int)
        df["is_holiday"] = np.fromiter((d in holidays for d in local.date), dtype=int, count=len(local))
        df["shift"] = shift_of(local.hour.to_numpy())
        df["line_kind"] = LINE_KINDS.get(line_kinds.get(line, "shared" if line == data.SHARED else "other"), 6)
        df["pieces_planned"] = _pieces_planned(local, line, prod)
        df["lag_1"] = known.shift(1).to_numpy()
        df["lag_24"] = known.shift(24).to_numpy()
        df["lag_168"] = known.shift(168).to_numpy()
        df["roll_24"] = known.shift(1).rolling(24, min_periods=12).mean().to_numpy()
        df["roll_24_lag24"] = known.shift(24).rolling(24, min_periods=12).mean().to_numpy()
        # same hour on each of the last 7 days (working days only, and the last rest day)
        daily_lags = np.column_stack([known.shift(24 * k).to_numpy() for k in range(1, 8)])
        lag_days_rest = np.column_stack([((local - pd.Timedelta(days=k)).day_of_week == rest_weekday) for k in range(1, 8)])
        with warnings.catch_warnings():   # all-NaN rows (start of history) are expected
            warnings.simplefilter("ignore", RuntimeWarning)
            work = np.where(lag_days_rest, np.nan, daily_lags)
            rest = np.where(lag_days_rest, daily_lags, np.nan)
            df["same_hour_7d"] = np.nanmean(work, axis=1) if work.size else np.nan
            df["same_hour_rest"] = np.nanmax(rest, axis=1) if rest.size else np.nan
        # level used to scale history features and the target: 7-day mean known a day ahead
        df["level"] = known.shift(24).rolling(168, min_periods=24).mean().ffill().to_numpy()
        if horizon_hours:
            fut = idx >= origin
            beyond = idx >= origin + pd.Timedelta(hours=24)
            # beyond one day, yesterday is not known yet: fall back to last week
            df.loc[beyond, "lag_24"] = df.loc[beyond, "lag_168"]
            df.loc[fut, "roll_24_lag24"] = pd.Series(df["roll_24_lag24"]).where(~beyond).ffill()[fut]
            df.loc[fut, "level"] = pd.Series(df["level"]).where(~fut).ffill()[fut]
        frames.append(df)
    out = pd.concat(frames, ignore_index=True) if frames else pd.DataFrame(columns=["line", "hour_ts", "kwh", *ALL, "level"])
    out.attrs["feature_version"] = FEATURE_VERSION
    return out


def scale(df: pd.DataFrame) -> pd.Series:
    """Per-row level, never zero (falls back to the line mean, then 1)."""
    lvl = df["level"].replace(0, np.nan)
    return lvl.fillna(df.groupby("line")["kwh"].transform("mean")).fillna(1.0).clip(lower=1e-3)


def matrix(df: pd.DataFrame, features: list[str]) -> pd.DataFrame:
    """Model input: history features divided by the line level."""
    sc = scale(df)
    X = df[features].astype(float).copy()
    for c in SCALED:
        if c in X:
            X[c] = X[c] / sc
    if "pieces_planned" in X:
        # pieces relative to the line's own typical day keeps factories comparable
        typical = df.groupby("line")["pieces_planned"].transform("median").replace(0, np.nan)
        X["pieces_planned"] = X["pieces_planned"] / typical
    return X


def factory_frame(conn, factory_id: str, start: datetime, end: datetime, *, until: datetime | None = None,
                  horizon_hours: int = 0) -> pd.DataFrame:
    """Load and build features for one factory (lines labelled with their kind)."""
    f = data.factory(conn, factory_id)
    hourly, prod = load_inputs(conn, factory_id, start, end)
    if hourly.empty:
        return pd.DataFrame()
    kinds = {lid: l["type"] for lid, l in data.lines(conn, factory_id).items()}
    return build(hourly, prod, f["timezone"], line_kinds=kinds, until=until, horizon_hours=horizon_hours)


# ---------------------------------------------------------------------------
# Daily features (anomaly model and per-piece rules)
# ---------------------------------------------------------------------------
def off_hours(local: pd.DatetimeIndex, working: tuple[int, int], rest_weekday: int = 4) -> np.ndarray:
    h0, h1 = working
    return (local.hour < h0) | (local.hour >= h1) | (local.day_of_week == rest_weekday)


def daily(hourly: pd.DataFrame, prod: pd.DataFrame, tz: str, working=(8, 22)) -> pd.DataFrame:
    """Per line per local day: kWh, off-hours kWh and share, pieces and kWh per piece."""
    h = hourly.copy()
    local = pd.DatetimeIndex(h["hour"]).tz_convert(tz)
    h["date"] = local.date
    h["off_kwh"] = np.where(off_hours(local, working), h["kwh"], 0.0)
    d = h.groupby(["line", "date"]).agg(kwh=("kwh", "sum"), off_kwh=("off_kwh", "sum"), hours=("kwh", "size")).reset_index()
    d = d[d["hours"] >= 20]   # skip partial days
    if not prod.empty:
        d = d.merge(prod[["line", "date", "pieces"]], on=["line", "date"], how="left")
    else:
        d["pieces"] = np.nan
    d["kwh_per_piece"] = d["kwh"] / d["pieces"].where(d["pieces"] > 0)
    d["off_share"] = d["off_kwh"] / d["kwh"].where(d["kwh"] > 0)
    return d
