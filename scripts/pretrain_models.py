#!/usr/bin/env python3
"""Pre-train the global models on public data and save them to the model registry.

    DATABASE_URL=... services/core/.venv/bin/python scripts/pretrain_models.py [--data-dir data/external]

1. Global energy forecast (XGBoost): the UCI Steel Industry Energy Consumption
   data (15-minute kWh of a steel plant, 2018) and any --energy-csv series.
   No factory data goes in, so each factory fine-tunes from it (after 30 days
   of its own data) and is scored on a hold-out the global model never saw.
2. Machine-fault classifier (XGBoost): UCI AI4I 2020 Predictive Maintenance.

Datasets are downloaded into --data-dir if missing (CC BY 4.0, UCI Machine
Learning Repository). Further energy series, e.g. the NIST machine energy
data, can be added with --energy-csv FILE (columns: timestamp, kwh; optional
--energy-tz and --energy-rest-weekday).
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/core"))

DATASETS = {
    "Steel_industry_data.csv": "https://archive.ics.uci.edu/static/public/851/steel+industry+energy+consumption.zip",
    "ai4i2020.csv": "https://archive.ics.uci.edu/static/public/601/ai4i+2020+predictive+maintenance+dataset.zip",
}


def fetch(data_dir: Path, name: str) -> Path:
    path = data_dir / name
    if path.exists():
        return path
    data_dir.mkdir(parents=True, exist_ok=True)
    print(f"downloading {DATASETS[name]}")
    with urllib.request.urlopen(DATASETS[name], timeout=120) as r:   # noqa: S310 - fixed https URLs
        zipfile.ZipFile(io.BytesIO(r.read())).extract(name, data_dir)
    return path


def energy_frame(series, name: str, tz: str, rest_weekday: int):
    """Hourly kWh series -> feature frame labelled as a pre-training source."""
    import pandas as pd

    from app.ml import features

    hourly = pd.DataFrame({"line": "plant", "hour": series.index, "kwh": series.to_numpy(), "filled_share": 0.0})
    df = features.build(hourly, pd.DataFrame(columns=["line", "date", "pieces", "machine_hours"]), tz,
                        line_kinds={"plant": "other"}, rest_weekday=rest_weekday, holidays=frozenset())
    df["line"] = name + ":plant"
    return df


def steel_frame(path: Path):
    import pandas as pd

    raw = pd.read_csv(path, encoding="utf-8-sig")
    ts = pd.to_datetime(raw["date"], format="%d/%m/%Y %H:%M").dt.tz_localize("Asia/Seoul")
    # readings are 15-minute totals stamped at the end of the interval
    s = pd.Series(raw["Usage_kWh"].to_numpy(), index=ts - pd.Timedelta(minutes=15)).tz_convert("UTC")
    hourly = s.resample("1h").sum(min_count=4)
    return energy_frame(hourly, "uci_steel", "Asia/Seoul", rest_weekday=6)   # Sunday


def csv_frame(path: Path, tz: str, rest_weekday: int):
    import pandas as pd

    raw = pd.read_csv(path)
    ts = pd.to_datetime(raw["timestamp"], utc=True)
    hourly = pd.Series(raw["kwh"].astype(float).to_numpy(), index=ts).resample("1h").sum(min_count=1)
    return energy_frame(hourly, path.stem, tz, rest_weekday)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    ap.add_argument("--data-dir", type=Path, default=ROOT / "data/external")
    ap.add_argument("--energy-csv", type=Path, action="append", default=[])
    ap.add_argument("--energy-tz", default="UTC")
    ap.add_argument("--energy-rest-weekday", type=int, default=6)
    ap.add_argument("--skip-forecast", action="store_true")
    ap.add_argument("--skip-fault", action="store_true")
    args = ap.parse_args()
    if not args.database_url:
        ap.error("set DATABASE_URL or --database-url")
    os.environ["DATABASE_URL"] = args.database_url

    import pandas as pd
    import psycopg
    from psycopg.rows import dict_row

    from app.ml import fault, forecast

    out = {}
    with psycopg.connect(args.database_url, row_factory=dict_row) as conn:
        if not args.skip_forecast:
            frames = [steel_frame(fetch(args.data_dir, "Steel_industry_data.csv"))]
            frames += [csv_frame(p, args.energy_tz, args.energy_rest_weekday) for p in args.energy_csv]
            out["forecast"] = forecast.train(conn, None, extra=pd.concat(frames, ignore_index=True), include_factories=False)
            conn.commit()
        if not args.skip_fault:
            df = fault.load_ai4i(fetch(args.data_dir, "ai4i2020.csv"))
            model, metrics = fault.train(df)
            row = fault.save(conn, model, metrics, source="UCI AI4I 2020 Predictive Maintenance")
            conn.commit()
            out["fault"] = {"model_id": row["id"], **{k: v for k, v in metrics.items() if k != "features"}}
    print(json.dumps(out, indent=2, default=str))
    return 0


if __name__ == "__main__":
    import _dotenv                      # services/core/.env, unless already set in the shell

    _dotenv.load()
    sys.exit(main())
