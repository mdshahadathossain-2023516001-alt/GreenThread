"""Hourly kWh forecast per line.

Baseline: seasonal naive (same hour last week). Main model: LightGBM (falls
back to scikit-learn's HistGradientBoosting if LightGBM is unavailable) on
hour, weekday, Friday/weekend, shift, last week's value, the line's recent
level and planned production (last week's pieces for that weekday, the best
proxy until a production plan is uploaded). A temperature column is used
when present in factory settings' weather feed (not in the MVP).

After 30 days of a factory's data it gets its own model; before that the
global model (trained on all factories, target scaled per line) is used.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

from . import data, registry

FEATURES = ["hour", "weekday", "is_friday", "shift", "lag_168", "lag_24", "level_7d", "pieces_lw"]


def _regressor():
    try:
        import lightgbm as lgb

        return lgb.LGBMRegressor(n_estimators=300, learning_rate=0.05, num_leaves=31, min_child_samples=10,
                                 subsample=0.9, colsample_bytree=0.9, verbose=-1), "lightgbm"
    except Exception:  # noqa: BLE001
        from sklearn.ensemble import HistGradientBoostingRegressor

        return HistGradientBoostingRegressor(max_iter=300, learning_rate=0.05), "sklearn_hgb"


def build_frame(hourly: pd.DataFrame, prod: pd.DataFrame, tz: str, until: datetime | None = None,
                horizon_hours: int = 0) -> pd.DataFrame:
    """One row per line-hour; with horizon_hours, future rows (kwh=NaN) are appended."""
    frames = []
    for line, g in hourly.groupby("line"):
        s = g.set_index("hour")["kwh"].asfreq("1h")
        end = until or s.index.max() + pd.Timedelta(hours=1)
        idx = pd.date_range(s.index.min(), end + pd.Timedelta(hours=horizon_hours - 1) if horizon_hours else s.index.max(),
                            freq="1h", tz="UTC")
        s = s.reindex(idx)
        df = pd.DataFrame({"line": line, "hour_ts": idx, "kwh": s.values})
        local = idx.tz_convert(tz)
        df["hour"] = local.hour
        df["weekday"] = local.day_of_week
        df["is_friday"] = (local.day_of_week == 4).astype(int)
        df["shift"] = np.select([(local.hour >= 8) & (local.hour < 16), (local.hour >= 16) & (local.hour < 20)], [1, 2], 0)
        df["lag_168"] = s.shift(168).values
        df["lag_24"] = s.shift(24).values
        # level known at forecast time: 7-day mean ending at the origin
        known = s.copy()
        if horizon_hours:
            known[idx >= end] = np.nan
        lvl = known.rolling(168, min_periods=24).mean().ffill()
        df["level_7d"] = lvl.values
        if horizon_hours:  # lag_24 is unknown beyond 24 h; use lag_168 proxy
            future = idx >= end + pd.Timedelta(hours=24)
            df.loc[future, "lag_24"] = df.loc[future, "lag_168"]
        # production last week, same weekday
        if not prod.empty and line in set(prod["line"]):
            p = prod[prod["line"] == line].set_index("date")["pieces"]
            lw_dates = (local - pd.Timedelta(days=7)).date
            df["pieces_lw"] = [float(p.get(d, 0.0)) for d in lw_dates]
        else:
            df["pieces_lw"] = 0.0
        frames.append(df)
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


def _scale(df: pd.DataFrame) -> pd.Series:
    s = df["level_7d"].replace(0, np.nan)
    return s.fillna(df.groupby("line")["kwh"].transform("mean")).fillna(1.0).clip(lower=1e-6)


class LineModel:
    """Pooled model across lines; the target is kWh divided by the line's 7-day level."""

    def __init__(self):
        self.model, self.algorithm = _regressor()
        self.resid_std = 0.1

    def fit(self, df: pd.DataFrame) -> "LineModel":
        d = df.dropna(subset=["kwh", "lag_168", "level_7d"])
        sc = _scale(d)
        X = d[FEATURES].assign(lag_168=d["lag_168"] / sc, lag_24=d["lag_24"] / sc, level_7d=1.0)
        y = d["kwh"] / sc
        self.model.fit(X, y)
        self.resid_std = float(np.std(y - self.model.predict(X)))
        return self

    def predict(self, df: pd.DataFrame) -> np.ndarray:
        sc = _scale(df)
        X = df[FEATURES].assign(lag_168=df["lag_168"] / sc, lag_24=df["lag_24"] / sc, level_7d=1.0).fillna(0)
        return np.clip(self.model.predict(X) * sc.values, 0, None)


def wape(y: np.ndarray, yhat: np.ndarray) -> float:
    denom = np.abs(y).sum()
    return float(np.abs(y - yhat).sum() / denom) if denom > 0 else float("nan")


def train(conn, factory_id: str | None, days: int = 90) -> dict:
    """Train on the last `days` days (one factory, or all factories for the global model)."""
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(days=days)
    fids = [factory_id] if factory_id else [r[0] if not isinstance(r, dict) else r["id"] for r in
                                            conn.execute("select id::text as id from public.factories").fetchall()]
    frames = []
    for fid in fids:
        f = data.factory(conn, fid)
        hourly = data.hourly_kwh(conn, fid, start, end)
        if hourly.empty:
            continue
        prod = data.production_daily(conn, fid, (start - timedelta(days=8)).date(), end.date())
        df = build_frame(hourly, prod, f["timezone"])
        df["line"] = fid + ":" + df["line"]
        frames.append(df)
    if not frames:
        raise LookupError("no hourly data to train on")
    df = pd.concat(frames, ignore_index=True)
    cutoff = df["hour_ts"].max() - pd.Timedelta(days=7)
    train_df, test_df = df[df["hour_ts"] <= cutoff], df[df["hour_ts"] > cutoff].dropna(subset=["kwh", "lag_168"])
    model = LineModel().fit(train_df)
    yhat = model.predict(test_df)
    test_error = wape(test_df["kwh"].to_numpy(), yhat)
    baseline = wape(test_df["kwh"].to_numpy(), test_df["lag_168"].to_numpy())
    model.fit(df)  # refit on everything for serving
    row = registry.save(conn, factory_id=factory_id, kind="forecast", algorithm=model.algorithm, model=model,
                        trained_from=df["hour_ts"].min(), trained_to=df["hour_ts"].max(), test_error=test_error,
                        metrics={"wape": test_error, "baseline_seasonal_naive_wape": baseline,
                                 "rows": int(len(df)), "test_hours": int(len(test_df))})
    return {"model_id": row["id"], "version": row["version"], "algorithm": model.algorithm,
            "test_wape": round(test_error, 4), "baseline_wape": round(baseline, 4)}


def ensure_model(conn, factory_id: str, min_days: int, max_age_days: int = 7) -> dict:
    """Pick the factory model (train it once 30 days of data exist) or the global one."""
    row = registry.latest(conn, factory_id, "forecast")
    span = conn.execute(
        "select extract(epoch from max(hour) - min(hour)) / 86400 as days from public.emissions_hourly where factory_id = %s and basis = 'meter'",
        (factory_id,)).fetchone()
    days = float((span["days"] if isinstance(span, dict) else span[0]) or 0)
    fresh = row and row["created_at"] > datetime.now(timezone.utc) - timedelta(days=max_age_days)
    if days >= min_days and (not row or row["factory_id"] != factory_id or not fresh):
        train(conn, factory_id)
    elif not row:
        train(conn, None)
    return registry.latest(conn, factory_id, "forecast")


def forecast(conn, factory_id: str, horizon: str = "day", min_days: int = 30) -> dict:
    hours = {"day": 24, "week": 168}[horizon]
    f = data.factory(conn, factory_id)
    row = ensure_model(conn, factory_id, min_days)
    model: LineModel = registry.load(row)
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    hourly = data.hourly_kwh(conn, factory_id, now - timedelta(days=21), now)
    if hourly.empty:
        raise LookupError("no recent data for this factory")
    prod = data.production_daily(conn, factory_id, (now - timedelta(days=30)).date(), now.date())
    df = build_frame(hourly, prod, f["timezone"], until=now, horizon_hours=hours)
    fut = df[df["hour_ts"] >= now].copy()
    fut["pred"] = model.predict(fut)
    z = 1.2816 * model.resid_std
    sc = _scale(fut).values
    fut["lower"] = np.clip(fut["pred"] - z * sc, 0, None)
    fut["upper"] = fut["pred"] + z * sc
    rows = [(factory_id, None if r.line == data.SHARED else r.line, r.hour_ts.to_pydatetime(), float(r.pred),
             float(r.lower), float(r.upper), row["id"]) for r in fut.itertuples()]
    with conn.cursor() as cur:
        cur.executemany(
            """insert into public.forecasts (factory_id, line_id, hour, kwh_forecast, kwh_lower, kwh_upper, model_id)
               values (%s, %s, %s, %s, %s, %s, %s)
               on conflict on constraint forecasts_key do update
                 set kwh_forecast = excluded.kwh_forecast, kwh_lower = excluded.kwh_lower,
                     kwh_upper = excluded.kwh_upper, model_id = excluded.model_id, created_at = now()""", rows)
    per_line = fut.groupby("line")["pred"].sum().round(2).to_dict()
    return {"model_id": row["id"], "model_scope": "factory" if row["factory_id"] else "global",
            "algorithm": row["algorithm"], "test_wape": row["test_error"], "hours": hours,
            "rows_written": len(rows), "kwh_by_line": per_line, "kwh_total": round(float(fut["pred"].sum()), 2)}
