"""Hourly kWh forecast per line with XGBoost.

Model      xgboost.XGBRegressor, reg:squarederror, 500 trees, depth 6, learning
           rate 0.05, early stopping after 50 rounds without improvement.
Features   features.DAY_AHEAD (calendar, Bangladesh holidays, planned pieces,
           lags of 24 h and 168 h, the 24 h mean ending a day earlier). The
           target and history features are divided by the line's level, so one
           pooled model serves lines and factories of any size.
Validation time-based: the last 14 days are held out, the 7 days before them
           drive early stopping. Never a random split.
Metric     MAPE of daily kWh on the hold-out (target < 10 % day-ahead) and hourly
           WAPE. The baseline is the same hour last week; if XGBoost does not beat
           it on the hold-out, the baseline is what gets served.
Scope      a global model (pre-trained on the UCI Steel data by
           scripts/pretrain_models.py, plus every factory in the database); a
           factory gets its own model, fine-tuned from the global one, once it
           has 30 days of data.
Storage    models/{factory_id|global}/forecast/{version}.json in Supabase Storage plus a row
           in ml_models. If a model's file is missing when it is needed, the row is
           marked, a warning is logged, and a replacement is trained from the
           factory's data (or the global model is used or rebuilt) instead of failing.
"""
from __future__ import annotations

import logging

import json
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import xgboost as xgb

from . import data, features, registry

log = logging.getLogger("greenthread.forecast")
ALGORITHM = "xgboost"
PARAMS = dict(n_estimators=500, max_depth=6, learning_rate=0.05, objective="reg:squarederror", tree_method="hist",
              subsample=0.9, colsample_bytree=0.9, min_child_weight=5, random_state=0, n_jobs=4)
EARLY_STOPPING = 50
HOLDOUT_DAYS = 14
VALID_DAYS = 7
FEATURES = features.DAY_AHEAD


class ForecastModel:
    """XGBoost booster plus what is needed to serve it; or the seasonal-naive baseline."""

    def __init__(self, booster: xgb.Booster | None, meta: dict):
        self.booster = booster
        self.meta = meta

    @property
    def serve(self) -> str:
        return self.meta.get("serve", "xgboost" if self.booster is not None else "baseline")

    @property
    def resid_std(self) -> float:
        return float(self.meta.get("resid_std", 0.15))

    @staticmethod
    def baseline(df: pd.DataFrame) -> np.ndarray:
        """Same hour last week (falling back to yesterday, then the recent mean)."""
        return df["lag_168"].fillna(df["lag_24"]).fillna(df["roll_24_lag24"]).fillna(0).to_numpy(dtype=float)

    def predict(self, df: pd.DataFrame) -> np.ndarray:
        if self.serve == "baseline" or self.booster is None:
            return np.clip(self.baseline(df), 0, None)
        X = features.matrix(df, self.meta["features"])
        return np.clip(self.booster.predict(xgb.DMatrix(X)) * features.scale(df).to_numpy(), 0, None)

    def document(self) -> dict:
        booster = json.loads(bytes(self.booster.save_raw("json"))) if self.booster is not None else None
        return {"meta": self.meta, "booster": booster}

    @classmethod
    def from_document(cls, doc: dict) -> "ForecastModel":
        booster = None
        if doc.get("booster") is not None:
            booster = xgb.Booster()
            booster.load_model(bytearray(json.dumps(doc["booster"]).encode()))
        return cls(booster, doc["meta"])


def wape(y: np.ndarray, yhat: np.ndarray) -> float:
    denom = np.abs(y).sum()
    return float(np.abs(y - yhat).sum() / denom) if denom > 0 else float("nan")


def daily_mape(frame: pd.DataFrame, col: str, tz: str = "Asia/Dhaka") -> float:
    """MAPE of each factory-day's total kWh (days with full data only)."""
    d = frame.assign(day=pd.DatetimeIndex(frame["hour_ts"]).tz_convert(tz).date,
                     factory=frame["line"].str.split(":").str[0])
    g = d.groupby(["factory", "day"]).agg(y=("kwh", "sum"), p=(col, "sum"), n=("kwh", "size"))
    g = g[(g["y"] > 0) & (g["n"] >= g["n"].max() * 0.9)]
    return float((np.abs(g["y"] - g["p"]) / g["y"]).mean()) if len(g) else float("nan")


def _rows(df: pd.DataFrame) -> pd.DataFrame:
    return df[df["kwh"].notna() & df["level"].notna() & df["lag_168"].notna()]


def _fit(train: pd.DataFrame, valid: pd.DataFrame, base: xgb.Booster | None) -> tuple[xgb.XGBRegressor, int]:
    m = xgb.XGBRegressor(**PARAMS, early_stopping_rounds=EARLY_STOPPING)
    m.fit(features.matrix(train, FEATURES), train["kwh"] / features.scale(train),
          eval_set=[(features.matrix(valid, FEATURES), valid["kwh"] / features.scale(valid))], xgb_model=base, verbose=False)
    base_rounds = base.num_boosted_rounds() if base is not None else 0
    return m, max(1, int(m.best_iteration) + 1 - base_rounds)


def fit_and_evaluate(df: pd.DataFrame, base: xgb.Booster | None = None, tz: str = "Asia/Dhaka") -> tuple[ForecastModel, dict]:
    """Train with a time-based split, compare with the baseline, refit on all data."""
    rows = _rows(df).copy()
    if rows.empty:
        raise LookupError("not enough history to train (needs at least 8 days)")
    # split each source (factory, or pre-training dataset) at its own end date
    source = rows["line"].astype(str).str.split(":").str[0]
    t_end = rows.groupby(source)["hour_ts"].transform("max")
    t_start = rows.groupby(source)["hour_ts"].transform("min")
    span_days = float(((t_end - t_start).dt.total_seconds() / 86400).min())
    full = span_days >= HOLDOUT_DAYS + VALID_DAYS + 7
    hold_days = HOLDOUT_DAYS if full else max(1, int(span_days * 0.25))
    valid_days = VALID_DAYS if full else max(1, int(span_days * 0.15))
    hold_start = t_end - pd.Timedelta(days=hold_days) + pd.Timedelta(hours=1)
    valid_start = hold_start - pd.Timedelta(days=valid_days)
    train = rows[rows["hour_ts"] < valid_start]
    valid = rows[(rows["hour_ts"] >= valid_start) & (rows["hour_ts"] < hold_start)]
    hold = rows[rows["hour_ts"] >= hold_start].copy()

    candidates = {"scratch": _fit(train, valid, None)}
    if base is not None:
        candidates["fine_tuned"] = _fit(train, valid, base)

    def valid_wape(m: xgb.XGBRegressor) -> float:
        return wape(valid["kwh"].to_numpy(), m.predict(features.matrix(valid, FEATURES)) * features.scale(valid).to_numpy())

    start_from = min(candidates, key=lambda k: valid_wape(candidates[k][0]))
    model, n_trees = candidates[start_from]

    hold["pred"] = np.clip(model.predict(features.matrix(hold, FEATURES)) * features.scale(hold).to_numpy(), 0, None)
    hold["base"] = ForecastModel.baseline(hold)
    y = hold["kwh"].to_numpy()
    m_wape, b_wape = wape(y, hold["pred"].to_numpy()), wape(y, hold["base"].to_numpy())
    m_mape, b_mape = daily_mape(hold, "pred", tz), daily_mape(hold, "base", tz)
    serve = ALGORITHM if m_wape < b_wape else "baseline"
    resid = (hold["kwh"] - (hold["pred"] if serve == ALGORITHM else hold["base"])) / features.scale(hold)

    final = xgb.XGBRegressor(**{**PARAMS, "n_estimators": n_trees})
    final.fit(features.matrix(rows, FEATURES), rows["kwh"] / features.scale(rows),
              xgb_model=base if start_from == "fine_tuned" else None, verbose=False)

    metrics = {
        "feature_version": features.FEATURE_VERSION, "features": FEATURES, "serve": serve, "start_from": start_from,
        "mape_daily": round(m_mape, 4), "baseline_mape_daily": round(b_mape, 4),
        "wape": round(m_wape, 4), "baseline_seasonal_naive_wape": round(b_wape, 4),
        "trees": n_trees, "holdout_days": hold_days, "valid_days": valid_days,
        "rows": int(len(rows)), "test_hours": int(len(hold)),
    }
    meta = {**metrics, "resid_std": float(np.nanstd(resid)) if len(resid) else 0.15}
    return ForecastModel(final.get_booster(), meta), metrics


def _training_frame(conn, factory_id: str | None, days: int, end: datetime | None = None) -> pd.DataFrame:
    end = (end or datetime.now(timezone.utc)).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(days=days)
    fids = [factory_id] if factory_id else [r["id"] if isinstance(r, dict) else r[0] for r in
                                            conn.execute("select id::text as id from public.factories").fetchall()]
    frames = []
    for fid in fids:
        df = features.factory_frame(conn, fid, start, end)
        if df.empty:
            continue
        df["line"] = fid + ":" + df["line"].astype(str)
        frames.append(df)
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


def _global_booster(conn, factory_id: str) -> xgb.Booster | None:
    """The global model to fine-tune from, unless it already saw this factory's data
    (its hold-out score would then be flattering)."""
    row = registry.latest(conn, None, "forecast", own_only=True)
    if not _usable(row) or factory_id in ((row.get("metrics") or {}).get("sources") or []):
        return None
    try:
        return ForecastModel.from_document(registry.load_json(row, conn)).booster
    except registry.ModelFileMissing:
        return None             # trained from scratch instead; the global row is now marked missing


def train(conn, factory_id: str | None, days: int = 90, extra: pd.DataFrame | None = None,
          include_factories: bool = True, reason: str | None = None, end: datetime | None = None) -> dict:
    """Train a factory model (fine-tuned from the global one) or the global model (factory_id=None).
    extra: pre-training frames for the global model (e.g. UCI Steel); include_factories=False
    pre-trains on those alone, so every factory can later be fine-tuned and evaluated fairly.
    end: the training window is the `days` before this hour (default: now), so a fixed
    dataset gives the same split and metrics whenever it is trained."""
    df = _training_frame(conn, factory_id, days, end) if (factory_id or include_factories) else pd.DataFrame()
    if extra is not None and not extra.empty:
        df = pd.concat([df, extra], ignore_index=True) if not df.empty else extra
    if df.empty:
        raise LookupError("no hourly data to train on")
    tz = data.factory(conn, factory_id)["timezone"] if factory_id else "Asia/Dhaka"
    base = _global_booster(conn, factory_id) if factory_id else None
    model, metrics = fit_and_evaluate(df, base, tz)
    metrics["sources"] = sorted(set(df["line"].astype(str).str.split(":").str[0]))
    if reason:
        metrics["trained_because"] = reason
    trained = _rows(df)["hour_ts"]
    row = registry.save_json(conn, factory_id=factory_id, kind="forecast", algorithm=ALGORITHM, document=model.document(),
                             trained_from=trained.min(), trained_to=trained.max(), test_error=metrics["wape"], metrics=metrics)
    return {"model_id": row["id"], "version": row["version"], "algorithm": ALGORITHM, "serve": metrics["serve"],
            "start_from": metrics["start_from"], "test_wape": metrics["wape"], "baseline_wape": metrics["baseline_seasonal_naive_wape"],
            "test_mape_daily": metrics["mape_daily"], "baseline_mape_daily": metrics["baseline_mape_daily"]}


def _usable(row: dict | None) -> bool:
    return bool(row) and row["algorithm"] == ALGORITHM and row["file_path"].endswith(".json") \
        and (row.get("metrics") or {}).get("feature_version") == features.FEATURE_VERSION


def _metered_days(conn, factory_id: str) -> float:
    span = conn.execute(
        "select extract(epoch from max(hour) - min(hour)) / 86400 as days from public.emissions_hourly where factory_id = %s and basis = 'meter'",
        (factory_id,)).fetchone()
    return float((span["days"] if isinstance(span, dict) else span[0]) or 0)


def ensure_model(conn, factory_id: str, min_days: int, max_age_days: int = 7) -> dict:
    """The factory model (trained once 30 days of data exist and refreshed weekly), else the global one."""
    row = registry.latest(conn, factory_id, "forecast")
    days = _metered_days(conn, factory_id)
    fresh = _usable(row) and row["created_at"] > datetime.now(timezone.utc) - timedelta(days=max_age_days)
    if days >= min_days and (not row or row["factory_id"] != factory_id or not fresh):
        train(conn, factory_id)
    elif not _usable(row):
        train(conn, None)
    return registry.latest(conn, factory_id, "forecast")


def load_model(conn, factory_id: str, min_days: int = 30) -> tuple[dict, ForecastModel]:
    """The model to serve. A missing model file never fails the forecast: the row is
    marked missing and a replacement is trained from the factory's data when it has
    enough, else the global model is used (and rebuilt if its file is gone too)."""
    for _ in range(3):
        row = ensure_model(conn, factory_id, min_days)
        if row is None:
            break
        try:
            return row, ForecastModel.from_document(registry.load_json(row, conn))
        except registry.ModelFileMissing as e:
            lost = e.row
            if _metered_days(conn, factory_id) >= min_days:
                log.warning("forecast model file %s is missing; retraining from factory %s's data", lost["file_path"], factory_id)
                train(conn, factory_id, reason=f"replaces model {lost['id']}, whose file was missing")
            elif lost["factory_id"] is None:
                log.warning("global forecast model file %s is missing; rebuilding the global model", lost["file_path"])
                train(conn, None, reason=f"replaces model {lost['id']}, whose file was missing")
            else:
                log.warning("forecast model file %s is missing; factory %s has too little data to retrain, "
                            "falling back to the global model", lost["file_path"], factory_id)
    raise LookupError(f"no forecast model could be loaded or rebuilt for factory {factory_id}")


def forecast(conn, factory_id: str, horizon: str = "day", min_days: int = 30) -> dict:
    hours = {"day": 24, "week": 168}[horizon]
    row, model = load_model(conn, factory_id, min_days)
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    df = features.factory_frame(conn, factory_id, now - timedelta(days=21), now, until=now, horizon_hours=hours)
    if df.empty:
        raise LookupError("no recent data for this factory")
    fut = df[df["hour_ts"] >= now].copy()
    fut["pred"] = model.predict(fut)
    z = 1.2816 * model.resid_std            # 80 % interval
    sc = features.scale(fut).to_numpy()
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
    metrics = row.get("metrics") or {}
    return {"model_id": row["id"], "model_scope": "factory" if row["factory_id"] else "global",
            "algorithm": row["algorithm"], "served": model.serve, "test_wape": row["test_error"],
            "test_mape_daily": metrics.get("mape_daily"), "hours": hours, "rows_written": len(rows),
            "kwh_by_line": per_line, "kwh_total": round(float(fut["pred"].sum()), 2)}
