import json
from datetime import datetime, timedelta, timezone

import pytest

from app.ingestion import bills, gaps
from app.ingestion.csv_ingest import CsvMapping, ingest_csv
from app.ingestion.readings import check_reading
from app.security import hash_token

from .conftest import FACTORY, ROOT

CUT_METER = "20000000-0000-4000-8000-000000000001"


def test_check_reading_rules():
    now = datetime(2026, 12, 5, tzinfo=timezone.utc)
    assert check_reading(1.0, now, 10, now=now) is None
    assert check_reading(-1, now, 10, now=now) == "negative_value"
    assert check_reading(11, now, 10, now=now) == "value_above_meter_maximum"
    assert check_reading(float("nan"), now, 10, now=now) == "value_not_a_number"
    assert check_reading(1, now + timedelta(hours=1), 10, now=now) == "timestamp_in_future"
    assert check_reading(1, now - timedelta(days=8), 10, now=now, late_days=7) == "older_than_late_window"


def test_csv_local_time_units_and_interval(conn):
    # a 15-minute logger export in Dhaka local time, Wh, keyed by device id
    csv = (
        "Time,Device,Energy (Wh)\n"
        "2026-06-01 08:00,MB-01,1500\n"
        "2026-06-01 08:15,MB-01,1500\n"
        "2026-06-01 08:30,MB-01,-5\n"            # negative -> rejected
        "2026-06-01 08:45,NOPE,1500\n"            # unknown meter -> rejected
        "not a date,MB-01,1500\n"                 # unparseable -> rejected
        "2026-06-01 08:15,MB-01,1500\n"           # duplicate row
    ).encode()
    m = CsvMapping(timestamp_column="Time", value_column="Energy (Wh)", meter_column="Device", unit="Wh", interval_minutes=15)
    r = ingest_csv(conn, FACTORY, csv, m)
    assert r.accepted == 30            # 2 rows x 15 minutes
    assert r.rejected == 3
    reasons = sorted(e["reason"] for e in r.errors)
    assert reasons == ["negative_value", "unknown_meter", "unparseable_row"]
    rows = conn.execute("select ts, value, quality::text from public.readings where meter_id = %s "
                        "and ts >= '2026-06-01 02:00+00' and ts < '2026-06-01 03:00+00' order by ts", (CUT_METER,)).fetchall()
    # 08:00 Dhaka = 02:00 UTC; 1500 Wh over 15 min = 0.1 kWh per minute
    assert rows[0]["ts"] == datetime(2026, 6, 1, 2, 0, tzinfo=timezone.utc)
    assert rows[0]["value"] == pytest.approx(0.1)
    assert {x["quality"] for x in rows} == {"raw"}
    assert len(rows) == 30


def test_csv_cumulative_register(conn):
    csv = b"ts,kwh\n2026-06-02T00:00:00Z,1000\n2026-06-02T00:01:00Z,1002\n2026-06-02T00:02:00Z,1005\n2026-06-02T00:03:00Z,900\n"
    m = CsvMapping(timestamp_column="ts", value_column="kwh", meter_id=CUT_METER, cumulative=True)
    r = ingest_csv(conn, FACTORY, csv, m)
    assert r.accepted == 2 and r.rejected == 1
    vals = [x["value"] for x in conn.execute(
        "select value from public.readings where meter_id = %s and ts >= '2026-06-02' and ts < '2026-06-02 00:05+00' order by ts",
        (CUT_METER,)).fetchall()]
    assert vals == [2.0, 3.0]


def test_csv_mapping_requires_meter():
    with pytest.raises(ValueError):
        CsvMapping(timestamp_column="t", value_column="v")


def _insert_series(conn, meter, start, minutes, value=1.0, skip=()):
    rows = [(meter, start + timedelta(minutes=i), value) for i in range(minutes) if i not in skip]
    with conn.cursor() as cur:
        cur.executemany("insert into public.readings (meter_id, ts, value) values (%s, %s, %s) on conflict do nothing", rows)


def test_gap_fill_interpolates_short_and_models_long_gaps(conn):
    meter = "20000000-0000-4000-8000-000000000005"
    start = datetime(2026, 5, 1, tzinfo=timezone.utc)
    # 29 days of history at 0.5 kWh/min, then a test day with a 30-minute and a 3-hour gap
    _insert_series(conn, meter, start, 29 * 1440, 0.5)
    day = start + timedelta(days=29)
    short = set(range(100, 130))
    long_ = set(range(600, 780))
    _insert_series(conn, meter, day, 1440, 0.5, skip=short | long_)
    conn.execute("update public.readings set value = 1.1 where meter_id = %s and ts = %s", (meter, day + timedelta(minutes=99)))
    conn.execute("update public.readings set value = 2.0 where meter_id = %s and ts = %s", (meter, day + timedelta(minutes=130)))

    res = gaps.fill_meter_gaps(conn, meter, day, day + timedelta(days=1))
    assert res == {"interpolated": 30, "model_filled": 180, "left_open": 0}
    filled = conn.execute("select ts, value from public.readings where meter_id = %s and quality = 'filled' and ts < %s order by ts",
                          (meter, day + timedelta(minutes=200))).fetchall()
    # linear from 1.1 to 2.0 across 31 steps
    assert filled[0]["value"] == pytest.approx(1.1 + 0.9 / 31)
    assert filled[-1]["value"] == pytest.approx(1.1 + 0.9 * 30 / 31)
    n_long = conn.execute("select count(*) as n from public.readings where meter_id = %s and quality = 'filled' "
                          "and ts >= %s and ts < %s", (meter, day + timedelta(minutes=600), day + timedelta(days=1))).fetchone()["n"]
    assert n_long == 180
    # a measured value arriving later replaces the filled one
    conn.execute("insert into public.readings (meter_id, ts, value) values (%s, %s, 0.7) "
                 "on conflict (meter_id, ts) do update set value = excluded.value, quality = excluded.quality "
                 "where readings.quality <> 'raw'", (meter, day + timedelta(minutes=650)))
    assert conn.execute("select quality::text as q from public.readings where meter_id = %s and ts = %s",
                        (meter, day + timedelta(minutes=650))).fetchone()["q"] == "raw"


def test_bill_regex_and_plausibility():
    text = "DESCO Electricity Bill\nBilling period 01/11/2026 to 30/11/2026\nUnits consumed: 42,500 kWh\nTotal amount payable: 531,250.00"
    f = bills.regex_extract(text)
    assert f.provider == "DESCO" and f.energy_source == "grid_electricity"
    assert f.quantity == 42500 and f.unit == "kWh" and f.cost_bdt == 531250
    assert (f.period_start, f.period_end) == ("2026-11-01", "2026-11-30")
    conf, issues = bills.plausibility(f.model_copy(update={"confidence": 0.95}))
    assert issues == [] and conf == pytest.approx(0.95)
    bad = f.model_copy(update={"unit": "m3", "confidence": 0.95})
    conf, issues = bills.plausibility(bad)
    assert "unit_does_not_match_source" in issues and conf < 0.9


def test_bill_bangla_digits():
    f = bills.regex_extract("TITAS GAS\nConsumption ৩,০০০ m3\n2026-11-01 2026-11-30")
    assert f.quantity == 3000 and f.unit == "m3" and f.energy_source == "natural_gas"


def test_every_bill_waits_for_a_person_and_is_spread_once_approved(conn, monkeypatch):
    bill = conn.execute("insert into public.bills (factory_id, file_path) values (%s, 'x.pdf') returning id::text as id", (FACTORY,)).fetchone()["id"]
    out = bills.apply_to_bill(conn, bill, b"\x89PNG not really", "image/png")
    assert out["needs_review"] and out["status"] == "pending_review" and out["method"] == "regex"

    good = bills.BillFields(provider="Titas", period_start="2026-03-01", period_end="2026-03-31", energy_source="natural_gas",
                            quantity=3100, unit="m3", cost_bdt=93000, confidence=0.97)
    monkeypatch.setattr(bills, "llm_extract", lambda *a, **k: good)
    bill2 = conn.execute("insert into public.bills (factory_id, file_path) values (%s, 'y.pdf') returning id::text as id", (FACTORY,)).fetchone()["id"]
    out = bills.apply_to_bill(conn, bill2, b"%PDF-1.4", "application/pdf")
    assert out["confidence"] >= 0.9 and out["issues"] == []
    assert out["needs_review"] and out["status"] == "pending_review", "even a confident, clean reading is not approved automatically"
    assert conn.execute("select count(*) as n from public.emissions_hourly where bill_id = %s", (bill2,)).fetchone()["n"] == 0
    conn.execute("update public.bills set status = 'approved' where id = %s", (bill2,))
    rows = conn.execute("select count(*) as n, sum(energy) as e, bool_and(energy_estimated = energy) as est "
                        "from public.emissions_hourly where bill_id = %s", (bill2,)).fetchone()
    assert rows["n"] == 31 * 24 and rows["e"] == pytest.approx(3100) and rows["est"]


def test_gateway_http_ingest(client, conn):
    token = "gt_test_token"
    meter = "20000000-0000-4000-8000-000000000002"
    with conn.transaction():
        conn.execute("insert into public.gateway_tokens (meter_id, factory_id, token_hash) values (%s, %s, %s)",
                     (meter, FACTORY, hash_token(token)))
    conn.commit()
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0) - timedelta(minutes=3)
    msg = {"meter_id": meter, "ts": now.isoformat(), "value": 12.48, "unit": "kWh", "seq": 10452}
    # the seeder fills up to the current hour: clear the minutes this test writes
    conn.execute("delete from public.readings where meter_id = %s and ts >= %s", (meter, now - timedelta(minutes=2)))
    conn.commit()
    auth = {"Authorization": f"Bearer {token}"}

    r = client.post("/ingest/readings", json=[msg, msg | {"seq": 10453}], headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["accepted"] == 1 and r.json()["duplicates"] == 1, r.json()

    r = client.post("/ingest/readings", json=msg | {"value": -1, "ts": (now - timedelta(minutes=1)).isoformat()}, headers=auth)
    assert r.json()["rejected"] == 1 and r.json()["errors"][0]["reason"] == "negative_value"
    r = client.post("/ingest/readings", json=msg | {"ts": (now - timedelta(days=8)).isoformat()}, headers=auth)
    assert r.json()["errors"][0]["reason"] == "older_than_late_window"
    r = client.post("/ingest/readings", json=msg | {"meter_id": CUT_METER}, headers=auth)
    assert r.json()["errors"][0]["reason"] == "meter_does_not_match_token"

    # the reading reached emissions_hourly straight away
    row = conn.execute("select energy from public.emissions_hourly where line_id = '10000000-0000-4000-8000-000000000002' "
                       "and hour = %s", (now.replace(minute=0),)).fetchone()
    assert row and row["energy"] >= 12.48

    conn.execute("update public.gateway_tokens set revoked_at = now() where token_hash = %s", (hash_token(token),))
    conn.commit()
    r = client.post("/ingest/readings", json=msg, headers=auth)
    assert r.status_code == 401
    conn.execute("delete from public.readings where meter_id = %s and ts = %s", (meter, now))
    conn.execute("delete from public.gateway_tokens where token_hash = %s", (hash_token(token),))
    conn.commit()


def test_csv_endpoint(client, headers, conn):
    csv = b"ts,kwh\n2026-06-03T00:00:00Z,1\n2026-06-03T00:01:00Z,1\n"
    mapping = json.dumps({"timestamp_column": "ts", "value_column": "kwh", "meter_id": CUT_METER})
    r = client.post("/ingest/csv", data={"factory_id": FACTORY, "mapping": mapping},
                    files={"file": ("m.csv", csv, "text/csv")}, headers=headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["accepted"] == 2 and body["emission_rows"] >= 1
    run = conn.execute("select kind, rows_accepted from public.ingestion_runs where id = %s", (body["run_id"],)).fetchone()
    assert run == {"kind": "csv", "rows_accepted": 2}
    r = client.post("/ingest/csv", data={"factory_id": FACTORY, "mapping": "{}"}, files={"file": ("m.csv", csv)}, headers=headers)
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_mapping"


def test_regex_fallback_reads_the_example_bills():
    """The fallback (no AI provider configured) on the three masked example bills: the
    quantity in each phrasing, readings x multiplying factor when only readings are
    printed (arithmetic in Python, never in the model), and no payment due date taken
    as the end of the billing period."""
    import json

    ex = ROOT / "services/core/prompts/examples"
    for name in ("desco", "titas"):
        want = json.loads((ex / f"{name}.json").read_text(encoding="utf-8"))
        got = bills.regex_extract((ex / f"{name}.txt").read_text(encoding="utf-8"))
        assert (got.quantity, got.unit, got.cost_bdt) == (want["units"], want["unit"], want["amount_bdt"]), name
        assert (got.period_start, got.period_end) == (want["period_start"], want["period_end"]), name
    reb = bills.regex_extract((ex / "reb.txt").read_text(encoding="utf-8"))
    assert reb.quantity == (603410 - 584210) * 1 and reb.unit == "kWh" and reb.cost_bdt == 241560
    gas = bills.regex_extract("TITAS GAS\nBilling period: 01/12/2024 - 31/12/2024\nGas consumed: 3,100 m3\n"
                              "Gas bill amount: Tk 93,000.00\nLast date of payment: 20-01-2025")
    assert (gas.quantity, gas.cost_bdt, gas.period_end) == (3100, 93000, "2024-12-31")
