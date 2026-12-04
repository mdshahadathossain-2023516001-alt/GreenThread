"""The shared Pandas feature pipeline."""
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

from app.ml import features


def _hourly(days=10, drop=()):
    idx = pd.date_range("2026-11-01", periods=24 * days, freq="1h", tz="UTC")
    kwh = 10 + 5 * np.sin(np.arange(len(idx)) * 2 * np.pi / 24)
    df = pd.DataFrame({"line": "L1", "hour": idx, "kwh": kwh, "filled_share": 0.0})
    return df.drop(index=list(drop)).reset_index(drop=True)


def _prod():
    days = pd.date_range("2026-10-25", "2026-11-12", freq="D").date
    return pd.DataFrame({"line": "L1", "date": days, "pieces": 1000.0, "machine_hours": 100.0})


def test_one_row_per_line_hour_and_missing_hours_flagged():
    df = features.build(_hourly(drop=[30, 31]), _prod(), "Asia/Dhaka", line_kinds={"L1": "sewing"})
    assert len(df) == 240 and df["missing"].sum() == 2
    assert df.attrs["feature_version"] == features.FEATURE_VERSION
    assert set(features.ALL) <= set(df.columns)
    assert (df["line_kind"] == features.LINE_KINDS["sewing"]).all()


def test_calendar_features_use_dhaka_time_friday_and_holidays():
    df = features.build(_hourly(days=50), _prod(), "Asia/Dhaka")
    local = pd.DatetimeIndex(df["hour_ts"]).tz_convert("Asia/Dhaka")
    assert (df.loc[local.day_of_week == 4, "is_rest_day"] == 1).all()          # Friday
    assert (df.loc[local.day_of_week == 4, "week_pos"] == 0).all()
    assert (df["hour"].to_numpy() == local.hour).all()
    victory_day = df[local.date == pd.Timestamp("2026-12-16").date()]
    assert len(victory_day) and (victory_day["is_holiday"] == 1).all()


def test_lags_and_rolling_means():
    h = _hourly()
    df = features.build(h, _prod(), "Asia/Dhaka")
    i = 200
    assert df.loc[i, "lag_1"] == h.loc[i - 1, "kwh"]
    assert df.loc[i, "lag_24"] == h.loc[i - 24, "kwh"]
    assert df.loc[i, "lag_168"] == h.loc[i - 168, "kwh"]
    assert np.isclose(df.loc[i, "roll_24"], h.loc[i - 24:i - 1, "kwh"].mean())
    assert np.isclose(df.loc[i, "roll_24_lag24"], h.loc[i - 47:i - 24, "kwh"].mean())
    assert df.loc[i, "pieces_planned"] == 1000


def test_forecast_rows_never_see_the_hours_they_predict():
    h = _hourly()
    origin = datetime(2026, 11, 8, tzinfo=timezone.utc)
    df = features.build(h, _prod(), "Asia/Dhaka", until=origin, horizon_hours=48)
    fut = df[df["hour_ts"] >= origin]
    assert len(fut) == 48
    # identical features whether or not the actual values after the origin exist
    truncated = features.build(h[h["hour"] < origin], _prod(), "Asia/Dhaka", until=origin, horizon_hours=48)
    cols = features.ALL + ["level"]
    pd.testing.assert_frame_equal(fut[cols].reset_index(drop=True),
                                  truncated[truncated["hour_ts"] >= origin][cols].reset_index(drop=True))
    assert fut["lag_1"].iloc[1:].isna().all()               # only the first hour has a known previous hour
    first_day = fut[fut["hour_ts"] < origin + timedelta(hours=24)]
    # within the first day, lag_24 is a real value from before the origin
    expected = h.set_index("hour")["kwh"]
    for r in first_day.itertuples():
        assert r.lag_24 == expected[r.hour_ts - timedelta(hours=24)]
    # beyond 24 hours, yesterday is unknown, so last week's value is used
    second = fut[fut["hour_ts"] >= origin + timedelta(hours=24)]
    assert (second["lag_24"] == second["lag_168"]).all()


def test_daily_features():
    d = features.daily(_hourly(), _prod(), "Asia/Dhaka")
    assert {"kwh", "off_kwh", "off_share", "kwh_per_piece"} <= set(d.columns)
    assert (d["kwh_per_piece"] > 0).all()
