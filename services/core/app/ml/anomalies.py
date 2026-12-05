"""Anomaly detection: fixed rules a factory can switch off, plus Isolation Forest.

Rules
  night_load            off-hours draw well above the line's own idle baseline
  idle_compressor       the same on utility lines (compressed air leaks, compressors left loaded)
  idle_machines         production lines drawing load on the weekly holiday (Friday)
  utility_excess        utility lines (compressors) above their same-hour load of the last two weeks, any time of day
  load_per_piece_spike  daily kWh per piece above 1.3x the line's 14-day median
Models
  isolation_forest      unusual days on (kWh, kWh/piece, off-hours share) per line
  machine_fault_risk    AI4I-trained XGBoost classifier on machine condition readings, when sent

Disable rules per factory with settings.disabled_anomaly_rules = ["night_load", ...].
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

from . import data, features

RULES = ["night_load", "idle_compressor", "idle_machines", "utility_excess", "load_per_piece_spike", "isolation_forest", "machine_fault_risk"]


def _off_hours(local: pd.DatetimeIndex, working: tuple[int, int]) -> np.ndarray:
    return features.off_hours(local, working)


def off_hours_events(hourly: pd.DataFrame, line_types: dict[str, str], tz: str, working=(8, 22),
                     ratio: float = 1.4, min_excess_kwh: float = 1.0) -> list[dict]:
    events = []
    for line, g in hourly.groupby("line"):
        s = g.set_index("hour")["kwh"].sort_index()
        local = s.index.tz_convert(tz)
        off = _off_hours(local, working)
        if off.sum() < 24:
            continue
        baseline = float(np.percentile(s[off], 20))
        flag = off & (s.values > max(baseline * ratio, baseline + min_excess_kwh))
        # group consecutive flagged hours (1-hour tolerance)
        idx = np.nonzero(flag)[0]
        if len(idx) == 0:
            continue
        groups, cur = [], [idx[0]]
        for i in idx[1:]:
            if i - cur[-1] <= 2:
                cur.append(i)
            else:
                groups.append(cur)
                cur = [i]
        groups.append(cur)
        ltype = line_types.get(line, "shared")
        for grp in groups:
            if len(grp) < 2:
                continue
            seg = s.iloc[grp]
            seg_local = local[grp]
            friday_day = bool(np.all(seg_local.day_of_week == 4)) and bool(np.all((seg_local.hour >= working[0]) & (seg_local.hour < working[1])))
            if ltype == "utility":
                kind = "idle_compressor"
            elif ltype != "shared" and friday_day:
                kind = "idle_machines"
            else:
                kind = "night_load"
            excess = float((seg - baseline).clip(lower=0).sum())
            events.append({
                "line": line, "kind": kind, "start_ts": seg.index[0].to_pydatetime(),
                "end_ts": (seg.index[-1] + pd.Timedelta(hours=1)).to_pydatetime(),
                "score": float(seg.mean() / baseline) if baseline > 0 else None, "excess_kwh": excess,
                "evidence": {"hours": len(grp), "avg_kwh": round(float(seg.mean()), 3),
                             "idle_baseline_kwh": round(baseline, 3), "excess_kwh": round(excess, 2),
                             "local_start": seg_local[0].isoformat()},
            })
    return events


def utility_excess_events(hourly: pd.DataFrame, line_types: dict[str, str], tz: str, ratio: float = 1.3,
                          min_hours: int = 3, min_excess_kwh: float = 2.0, weeks: int = 3) -> list[dict]:
    """Utility lines (compressors, boilers) drawing well above their own load for the
    same hour of the week over the previous two weeks, during working hours too:
    catches daytime compressed-air leaks that the off-hours rules cannot see."""
    events = []
    for line, g in hourly.groupby("line"):
        if line_types.get(line) != "utility":
            continue
        s = g.set_index("hour")["kwh"].sort_index().asfreq("1h")
        # median of the same hour over the last `weeks` weeks: one holiday week does not drag it down
        base = pd.concat([s.shift(168 * k) for k in range(1, weeks + 1)], axis=1).median(axis=1)
        flag = (s > base * ratio) & ((s - base) > min_excess_kwh / min_hours)
        run: list[pd.Timestamp] = []
        for t, f in list(flag.items()) + [(None, False)]:
            if f:
                run.append(t)
                continue
            if len(run) >= min_hours:
                seg, b = s[run], base[run]
                excess = float((seg - b).clip(lower=0).sum())
                if excess >= min_excess_kwh:
                    events.append({
                        "line": line, "kind": "utility_excess", "start_ts": run[0].to_pydatetime(),
                        "end_ts": (run[-1] + pd.Timedelta(hours=1)).to_pydatetime(),
                        "score": float((seg / b).mean()), "excess_kwh": excess,
                        "evidence": {"hours": len(run), "avg_kwh": round(float(seg.mean()), 3),
                                     "baseline_kwh": round(float(b.mean()), 3), "excess_kwh": round(excess, 2),
                                     "local_start": run[0].tz_convert(tz).isoformat()},
                    })
            run = []
    return events


def daily_line_stats(hourly: pd.DataFrame, prod: pd.DataFrame, tz: str, working=(8, 22)) -> pd.DataFrame:
    return features.daily(hourly, prod, tz, working)


def per_piece_events(daily: pd.DataFrame, ratio: float = 1.3) -> list[dict]:
    events = []
    for line, g in daily.dropna(subset=["kwh_per_piece"]).groupby("line"):
        g = g.sort_values("date").reset_index(drop=True)
        med = g["kwh_per_piece"].shift(1).rolling(14, min_periods=7).median()
        flag = g["kwh_per_piece"] > ratio * med
        run: list[int] = []
        for i in list(np.nonzero(flag.to_numpy())[0]) + [None]:
            if i is not None and (not run or i == run[-1] + 1):
                run.append(i)
                continue
            if run:
                seg = g.iloc[run]
                base = float(med.iloc[run[0]])
                excess = float((seg["kwh"] - base * seg["pieces"]).clip(lower=0).sum())
                events.append({
                    "line": line, "kind": "load_per_piece_spike",
                    "start_ts": datetime.combine(seg["date"].iloc[0], datetime.min.time(), timezone.utc),
                    "end_ts": datetime.combine(seg["date"].iloc[-1] + timedelta(days=1), datetime.min.time(), timezone.utc),
                    "score": float((seg["kwh_per_piece"] / base).max()), "excess_kwh": excess,
                    "evidence": {"days": len(run), "median_kwh_per_piece": round(base, 4),
                                 "kwh_per_piece": [round(float(v), 4) for v in seg["kwh_per_piece"]],
                                 "dates": [str(d) for d in seg["date"]], "excess_kwh": round(excess, 2)},
                })
            run = [i] if i is not None else []
    return events


def isolation_events(daily: pd.DataFrame, contamination: float = 0.02) -> list[dict]:
    from sklearn.ensemble import IsolationForest

    d = daily.dropna(subset=["kwh_per_piece", "off_share"]).copy()
    if len(d) < 30:
        return []
    feats = ["kwh", "kwh_per_piece", "off_share"]
    z = d.groupby("line")[feats].transform(lambda x: (x - x.mean()) / (x.std() or 1))
    model = IsolationForest(n_estimators=200, contamination=contamination, random_state=0).fit(z.fillna(0))
    d["score"] = -model.score_samples(z.fillna(0))
    d["flag"] = model.predict(z.fillna(0)) == -1
    out = []
    for i, r in d[d["flag"]].iterrows():
        out.append({
            "line": r["line"], "kind": "isolation_forest",
            "start_ts": datetime.combine(r["date"], datetime.min.time(), timezone.utc),
            "end_ts": datetime.combine(r["date"] + timedelta(days=1), datetime.min.time(), timezone.utc),
            "score": float(r["score"]), "excess_kwh": None,
            "evidence": {"kwh": round(float(r["kwh"]), 2), "kwh_per_piece": round(float(r["kwh_per_piece"]), 4),
                         "off_hours_share": round(float(r["off_share"]), 3),
                         "z": {k: round(float(z.loc[i, k]), 2) for k in feats}},
        })
    return out


def fault_events(conn, factory_id: str, readings: list[dict]) -> tuple[list[dict], dict]:
    """Score machine condition readings with the AI4I fault classifier."""
    from . import fault

    loaded = fault.load(conn)
    if loaded is None:
        return [], {"status": "not_trained", "message": "run scripts/pretrain_models.py to train the fault classifier"}
    booster, meta = loaded
    meter_ids = list({r["meter_id"] for r in readings})
    rows = conn.execute("select id::text as id, line_id::text as line_id from public.meters where factory_id = %s and id = any(%s::uuid[])",
                        (factory_id, meter_ids)).fetchall()
    line_of = {r["id"] if isinstance(r, dict) else r[0]: (r["line_id"] if isinstance(r, dict) else r[1]) for r in rows}
    known = [r for r in readings if r["meter_id"] in line_of]
    if not known:
        return [], {"status": "ok", "model_id": meta["model_id"], "scored": 0}
    probs = fault.score(booster, known)
    events = []
    for r, p in zip(known, probs):
        if p < meta.get("threshold", fault.RISK_THRESHOLD):
            continue
        ts = r["ts"] if isinstance(r["ts"], datetime) else datetime.fromisoformat(str(r["ts"]))
        events.append({"line": line_of[r["meter_id"]] or data.SHARED, "kind": "machine_fault_risk", "start_ts": ts,
                       "end_ts": ts + timedelta(hours=1), "score": float(p), "excess_kwh": None,
                       "evidence": {"failure_probability": round(float(p), 3), "meter_id": r["meter_id"],
                                    "model_id": meta["model_id"],
                                    "reading": {k: r.get(k) for k in ("type", "air_temp_k", "process_temp_k", "rpm",
                                                                      "torque_nm", "tool_wear_min")}}})
    return events, {"status": "ok", "model_id": meta["model_id"], "scored": len(known),
                    "max_failure_probability": round(float(probs.max()), 3)}


def detect(conn, factory_id: str, start: datetime | None = None, end: datetime | None = None, persist: bool = True,
           machine_readings: list[dict] | None = None) -> dict:
    end = end or datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    start = start or end - timedelta(days=30)
    f = data.factory(conn, factory_id)
    settings = f["settings"] or {}
    disabled = set(settings.get("disabled_anomaly_rules", []))
    working = tuple(settings.get("working_hours", [8, 22]))
    line_types = {lid: l["type"] for lid, l in data.lines(conn, factory_id).items()}
    # 14 extra days of history for baselines
    hourly, prod = features.load_inputs(conn, factory_id, start - timedelta(days=14), end)
    if hourly.empty:
        return {"events": [], "count": 0}

    events = []
    events += [e for e in off_hours_events(hourly, line_types, f["timezone"], working) if e["kind"] not in disabled]
    if "utility_excess" not in disabled:
        events += utility_excess_events(hourly, line_types, f["timezone"])
    daily = daily_line_stats(hourly, prod, f["timezone"], working)
    if "load_per_piece_spike" not in disabled:
        events += per_piece_events(daily)
    if "isolation_forest" not in disabled:
        events += isolation_events(daily)
    events = [e for e in events if e["end_ts"] > start]

    fault_info = None
    if machine_readings is None:
        # stored machine condition readings in the window (uploaded or simulated)
        rows = conn.execute(
            """select meter_id::text as meter_id, ts, type, air_temp_k, process_temp_k, rpm, torque_nm, tool_wear_min
                 from public.machine_readings where factory_id = %s and ts >= %s and ts < %s order by ts limit 50000""",
            (factory_id, start, end)).fetchall()
        machine_readings = [dict(r) for r in rows] or None
    if machine_readings and "machine_fault_risk" not in disabled:
        risky, fault_info = fault_events(conn, factory_id, machine_readings)
        worst: dict[str, float] = {}
        for e in risky:
            worst[e["line"]] = max(worst.get(e["line"], 0.0), e["score"])
        for e in events:      # failure probability feeds the evidence of energy anomalies on that line
            if e["line"] in worst:
                e["evidence"]["fault_probability"] = round(worst[e["line"]], 3)
        events += risky

    if persist and events:
        with conn.cursor() as cur:
            cur.executemany(
                """insert into public.anomalies (factory_id, line_id, kind, start_ts, end_ts, score, excess_kwh, evidence)
                   values (%s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                   on conflict (factory_id, line_id, kind, start_ts) do update
                     set end_ts = excluded.end_ts, score = excluded.score, excess_kwh = excluded.excess_kwh,
                         evidence = excluded.evidence""",
                [(factory_id, None if e["line"] == data.SHARED else e["line"], e["kind"], e["start_ts"], e["end_ts"],
                  e["score"], e["excess_kwh"], json.dumps(e["evidence"])) for e in events])
    counts: dict[str, int] = {}
    for e in events:
        counts[e["kind"]] = counts.get(e["kind"], 0) + 1
    return {"count": len(events), "by_kind": counts, "window": [start.isoformat(), end.isoformat()], "fault_model": fault_info,
            "events": [{**e, "start_ts": e["start_ts"].isoformat(), "end_ts": e["end_ts"].isoformat()} for e in events]}
