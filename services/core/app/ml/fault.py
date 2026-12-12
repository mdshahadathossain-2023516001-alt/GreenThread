"""Machine-fault classifier (XGBoost) trained on UCI AI4I 2020 Predictive Maintenance.

Input per machine reading: product quality type (L/M/H), air and process
temperature (K), rotational speed (rpm), torque (Nm), tool wear (min).
Output: the probability that the machine fails soon. Factories that send
these readings (POST /anomalies with machine_readings) get a
machine_fault_risk anomaly, and the probability is added to the evidence of
energy anomalies on the same line.

The AI4I data is downloaded by scripts/pretrain_models.py. Its failure labels
follow published rules (heat dissipation, power, overstrain, tool wear), which
synthetic() reproduces so tests can run without the download.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import xgboost as xgb

from . import registry

ALGORITHM = "xgboost_classifier"
FEATURES = ["type_code", "air_temp_k", "process_temp_k", "rpm", "torque_nm", "tool_wear_min",
            "temp_diff_k", "power_w", "strain"]
TYPE_CODE = {"L": 0, "M": 1, "H": 2}
AI4I_COLUMNS = {"Type": "type", "Air temperature [K]": "air_temp_k", "Process temperature [K]": "process_temp_k",
                "Rotational speed [rpm]": "rpm", "Torque [Nm]": "torque_nm", "Tool wear [min]": "tool_wear_min",
                "Machine failure": "failure"}
RISK_THRESHOLD = 0.5


def with_derived(df: pd.DataFrame) -> pd.DataFrame:
    d = df.copy()
    d["type_code"] = d["type"].map(TYPE_CODE).fillna(0).astype(int)
    d["temp_diff_k"] = d["process_temp_k"] - d["air_temp_k"]
    d["power_w"] = d["torque_nm"] * d["rpm"] * 2 * np.pi / 60
    d["strain"] = d["tool_wear_min"] * d["torque_nm"]
    return d


def load_ai4i(path) -> pd.DataFrame:
    df = pd.read_csv(path, encoding="utf-8-sig").rename(columns=AI4I_COLUMNS)
    return df[list(AI4I_COLUMNS.values())]


def synthetic(n: int = 6000, seed: int = 0) -> pd.DataFrame:
    """AI4I-like data using the dataset's documented failure rules."""
    rng = np.random.default_rng(seed)
    typ = rng.choice(["L", "M", "H"], n, p=[0.5, 0.3, 0.2])
    air = rng.normal(300, 2, n)
    proc = air + 10 + rng.normal(0, 1, n)
    rpm = np.clip(rng.normal(1540, 180, n), 1160, 2890)
    torque = np.clip(rng.normal(40, 10, n), 3, 77)
    wear = rng.integers(0, 254, n)
    power = torque * rpm * 2 * np.pi / 60
    strain_limit = np.select([typ == "L", typ == "M"], [11000, 12000], 13000)
    hdf = ((proc - air) < 8.6) & (rpm < 1380)
    pwf = (power < 3500) | (power > 9000)
    osf = wear * torque > strain_limit
    twf = (wear >= 200) & (wear <= 240) & (rng.random(n) < 0.1)
    rnf = rng.random(n) < 0.001
    return pd.DataFrame({"type": typ, "air_temp_k": air, "process_temp_k": proc, "rpm": rpm, "torque_nm": torque,
                         "tool_wear_min": wear, "failure": (hdf | pwf | osf | twf | rnf).astype(int)})


def train(df: pd.DataFrame, seed: int = 0) -> tuple[xgb.XGBClassifier, dict]:
    """Stratified 80/20 split (AI4I rows are independent machines, not a time series)."""
    from sklearn.metrics import average_precision_score, recall_score, roc_auc_score
    from sklearn.model_selection import train_test_split

    d = with_derived(df)
    X, y = d[FEATURES].astype(float), d["failure"].astype(int)
    Xtr, Xte, ytr, yte = train_test_split(X, y, test_size=0.2, stratify=y, random_state=seed)
    pos = max(int(ytr.sum()), 1)
    model = xgb.XGBClassifier(n_estimators=300, max_depth=4, learning_rate=0.1, subsample=0.9, colsample_bytree=0.9,
                              scale_pos_weight=(len(ytr) - pos) / pos, eval_metric="aucpr", random_state=seed, n_jobs=4)
    model.fit(Xtr, ytr, verbose=False)
    p = model.predict_proba(Xte)[:, 1]
    metrics = {"roc_auc": round(float(roc_auc_score(yte, p)), 4), "pr_auc": round(float(average_precision_score(yte, p)), 4),
               "recall_at_0_5": round(float(recall_score(yte, p >= RISK_THRESHOLD)), 4),
               "failure_rate": round(float(y.mean()), 4), "rows": int(len(d)), "features": FEATURES}
    model.fit(X, y, verbose=False)     # serve the model trained on all rows
    return model, metrics


def save(conn, model: xgb.XGBClassifier, metrics: dict, source: str) -> dict:
    doc = {"meta": {**metrics, "source": source, "threshold": RISK_THRESHOLD},
           "booster": json.loads(bytes(model.get_booster().save_raw("json")))}
    now = datetime.now(timezone.utc)
    return registry.save_json(conn, factory_id=None, kind="fault", algorithm=ALGORITHM, document=doc, trained_from=None,
                              trained_to=now, test_error=1 - metrics["roc_auc"], metrics={**metrics, "source": source})


def load(conn) -> tuple[xgb.Booster, dict] | None:
    row = registry.latest(conn, None, "fault", own_only=True)
    if not row:
        return None
    try:
        doc = registry.load_json(row, conn)
    except registry.ModelFileMissing:
        # the row is now marked missing; scripts/pretrain_models.py rebuilds the fault model
        return None
    booster = xgb.Booster()
    booster.load_model(bytearray(json.dumps(doc["booster"]).encode()))
    return booster, {**doc["meta"], "model_id": row["id"]}


def score(booster: xgb.Booster, readings: list[dict]) -> np.ndarray:
    d = with_derived(pd.DataFrame(readings))
    return booster.predict(xgb.DMatrix(d[FEATURES].astype(float)))
