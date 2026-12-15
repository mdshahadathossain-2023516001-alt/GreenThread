"""XGBoost forecast: trains fast, beats the same-hour-last-week baseline, stored as JSON."""
import json
import time
from datetime import timedelta

from app import storage
from app.ml import features, forecast, registry

from .conftest import FACTORY, FIXED_END


def test_trains_on_seed_data_under_60s_and_beats_baseline(fixed_conn):
    """On seed data that ends at a fixed hour, so the 14-day hold-out and the metrics
    do not move with the date and hour the suite runs at."""
    conn = fixed_conn
    t = time.perf_counter()
    out = forecast.train(conn, FACTORY, end=FIXED_END)
    elapsed = time.perf_counter() - t
    assert elapsed < 60, f"training took {elapsed:.1f}s"
    assert out["algorithm"] == "xgboost" and out["serve"] == "xgboost"
    assert out["test_wape"] < out["baseline_wape"], out
    assert out["test_mape_daily"] < out["baseline_mape_daily"], out
    assert out["test_mape_daily"] < 0.10, "day-ahead target: MAPE under 10 %"

    row = registry.latest(conn, FACTORY, "forecast", own_only=True)
    assert row["file_path"] == f"models/{FACTORY}/forecast/{row['version']}.json"      # the full Storage path
    assert row["trained_to"] == FIXED_END - timedelta(hours=1)
    m = row["metrics"]
    assert m["holdout_days"] == 14 and m["valid_days"] == 7
    assert m["feature_version"] == features.FEATURE_VERSION and "lag_1" not in m["features"]
    doc = registry.load_json(row)
    assert doc["meta"]["serve"] == "xgboost" and doc["booster"]["learner"]
    model = forecast.ForecastModel.from_document(doc)
    assert model.booster.num_boosted_rounds() == m["trees"] <= 500


def test_baseline_is_served_when_the_model_loses():
    model = forecast.ForecastModel(None, {"serve": "baseline"})
    import pandas as pd

    df = pd.DataFrame({"lag_168": [5.0, None], "lag_24": [9.0, 7.0], "roll_24_lag24": [1.0, 1.0]})
    assert list(model.predict(df)) == [5.0, 7.0]


def test_global_model_fine_tunes_factory_without_leakage(conn):
    """A global model that never saw the factory is used as the starting point;
    one that did see it is not (its hold-out score would be flattering)."""
    clean = forecast.train(conn, None, include_factories=True)
    assert FACTORY in registry.latest(conn, None, "forecast", own_only=True)["metrics"]["sources"]
    assert forecast._global_booster(conn, FACTORY) is None
    assert clean["serve"] in ("xgboost", "baseline")
