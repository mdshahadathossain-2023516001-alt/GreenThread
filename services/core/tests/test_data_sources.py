"""Plan 3 phase F: Excel uploads, production logs, tariff templates, the knit/woven simulator."""
from __future__ import annotations

import io
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from openpyxl import Workbook

from app.ml import anomalies, fault
from app.optimize import scheduler

from .conftest import DB_URL, FACTORY

ROOT = Path(__file__).resolve().parents[3]
METER = "20000000-0000-4000-8000-000000000005"          # Finishing 1 DB
KNIT = "f0000000-0000-4000-8000-0000000000c1"
WOVEN = "f0000000-0000-4000-8000-0000000000c2"


def xlsx(rows: list[list]) -> bytes:
    wb = Workbook()
    ws = wb.active
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_preview_reads_csv_and_excel(client, headers):
    data = xlsx([["Timestamp", "kWh"], [datetime(2026, 11, 3, 8, 0), 12.5], [datetime(2026, 11, 3, 8, 15), 13]])
    r = client.post("/ingest/preview", headers=headers, files={"file": ("meter.xlsx", data, "application/octet-stream")})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["kind"] == "xlsx" and p["columns"] == ["Timestamp", "kWh"] and p["row_count"] == 2
    assert p["rows"][0] == ["2026-11-03 08:00:00", "12.5"]
    r = client.post("/ingest/preview", headers=headers, files={"file": ("m.csv", b"a,b\n1,2\n", "text/csv")})
    assert r.json()["kind"] == "csv" and r.json()["rows"] == [["1", "2"]]


def test_meter_readings_from_excel(client, headers, conn):
    t0 = datetime(2026, 11, 3, 10, 0)            # factory-local time (Asia/Dhaka)
    rows = [["When", "Energy (kWh)"]] + [[t0 + timedelta(minutes=15 * i), 3.0] for i in range(4)]
    mapping = {"timestamp_column": "When", "value_column": "Energy (kWh)", "meter_id": METER, "interval_minutes": 15}
    conn.execute("delete from public.readings where meter_id = %s and ts >= '2026-11-03 04:00+00' and ts < '2026-11-03 05:00+00'", (METER,))
    conn.commit()
    r = client.post("/ingest/csv", headers=headers, data={"factory_id": FACTORY, "mapping": json.dumps(mapping)},
                    files={"file": ("export.xlsx", xlsx(rows), "application/octet-stream")})
    assert r.status_code == 200, r.text
    assert r.json()["accepted"] == 60 and r.json()["rejected"] == 0          # 4 x 15 minutes, spread per minute
    total = conn.execute("select sum(value) as v from public.readings where meter_id = %s and ts >= '2026-11-03 04:00+00' "
                         "and ts < '2026-11-03 05:00+00'", (METER,)).fetchone()["v"]
    assert total == pytest.approx(12.0)


def test_production_logs_from_excel_with_orders(client, headers, conn):
    rows = [["Date", "Line", "Shift", "Pieces", "Line hours", "PO"],
            [datetime(2026, 11, 3), "Sewing 1", "A", 1200, 64, "PO-2026-0001"],
            [datetime(2026, 11, 3), "sewing 1", "B", 900, 48, ""],
            [datetime(2026, 11, 3), "Sewing 9", "A", 10, 1, ""],
            [datetime(2026, 11, 3), "Sewing 2", "A", 10, 1, "PO-UNKNOWN"]]
    mapping = {"date_column": "Date", "line_column": "Line", "shift_column": "Shift", "pieces_column": "Pieces",
               "machine_hours_column": "Line hours", "order_column": "PO"}
    r = client.post("/ingest/production", headers=headers, data={"factory_id": FACTORY, "mapping": json.dumps(mapping)},
                    files={"file": ("production.xlsx", xlsx(rows), "application/octet-stream")})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["accepted"] == 2 and out["rejected"] == 2
    assert {e["reason"] for e in out["errors"]} == {"unknown_line", "unknown_order"}
    row = conn.execute("""select pl.pieces, pl.machine_hours, o.po_number from public.production_logs pl
                            left join public.orders o on o.id = pl.order_id
                           where pl.factory_id = %s and pl.date = '2026-11-03' and pl.shift = 'A'
                             and pl.line_id = '10000000-0000-4000-8000-000000000002'""", (FACTORY,)).fetchone()
    assert row["pieces"] == 1200 and float(row["machine_hours"]) == 64 and row["po_number"] == "PO-2026-0001"


def test_scheduler_uses_the_template_unless_the_factory_overrides(conn):
    tid = conn.execute("""insert into public.tariff_templates (name, customer_class, peak_start, peak_end, peak_rate,
                              offpeak_rate, demand_charge, effective_from, source_url)
                          values ('Test TOU', 'TEST-PYTEST', '18:00', '22:00', 20, 12, 100, '2026-01-01',
                                  'https://example.test/order') returning id""").fetchone()["id"]
    conn.execute("update public.tariffs set active = false where factory_id = %s", (FACTORY,))
    conn.execute("""insert into public.tariffs (factory_id, name, template_id, peak_start, peak_end, peak_bdt_per_kwh,
                          offpeak_bdt_per_kwh, demand_charge_bdt_per_kw)
                    values (%s, 'Factory tariff', %s, null, null, null, 11, null)""", (FACTORY, tid))
    t, note = scheduler.load_tariff(conn, FACTORY, {})
    assert note is None and t.name == "Test TOU"
    assert (t.peak_bdt_per_kwh, t.offpeak_bdt_per_kwh, t.demand_charge_bdt_per_kw) == (20, 11, 100)   # off-peak overridden
    assert t.peak_start.hour == 18 and t.peak_end.hour == 22


@pytest.fixture(scope="module")
def simulated(database):
    out = subprocess.run([sys.executable, str(ROOT / "scripts/simulate_factory.py"), "--days", "60", "--database-url", DB_URL],
                         check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


def test_simulator_builds_knit_and_woven_factories(simulated, conn):
    for fid in (KNIT, WOVEN):
        q = conn.execute("""select sum(energy_simulated) as sim, sum(energy_raw) as raw, count(distinct energy_source) as sources
                              from public.emissions_hourly where factory_id = %s""", (fid,)).fetchone()
        assert q["sim"] > 0 and q["raw"] == 0 and q["sources"] == 3, q      # every reading is labelled simulated
        ev = conn.execute("select kind, count(*) as n from public.simulated_events where factory_id = %s group by kind", (fid,)).fetchall()
        assert {e["kind"]: e["n"] for e in ev} == {"compressor_air_leak": 4, "machine_failure": 2}
        assert conn.execute("select count(*) as n from public.production_logs where factory_id = %s and order_id is not null",
                            (fid,)).fetchone()["n"] > 0
    knit_gas = conn.execute("select sum(energy) as e from public.emissions_hourly where factory_id = %s and energy_source = 'natural_gas'",
                            (KNIT,)).fetchone()["e"]
    woven_gas = conn.execute("select sum(energy) as e from public.emissions_hourly where factory_id = %s and energy_source = 'natural_gas'",
                             (WOVEN,)).fetchone()["e"]
    assert knit_gas > 4 * woven_gas, "knit composite is boiler-heavy"


def test_anomaly_detection_finds_the_injected_faults(simulated, conn):
    model, metrics = fault.train(fault.synthetic(6000))
    fault.save(conn, model, metrics, source="synthetic test data")
    conn.commit()
    leaks_found = leaks = failures_found = failures = 0
    for fid in (KNIT, WOVEN):
        end = datetime.now(timezone.utc)
        out = anomalies.detect(conn, fid, end - timedelta(days=58), end, persist=False)
        for e in conn.execute("select kind, start_ts, end_ts from public.simulated_events where factory_id = %s", (fid,)).fetchall():
            want = ("idle_compressor", "utility_excess") if e["kind"] == "compressor_air_leak" else ("machine_fault_risk",)
            hit = any(x["kind"] in want and datetime.fromisoformat(x["start_ts"]) < e["end_ts"] + timedelta(hours=6)
                      and datetime.fromisoformat(x["end_ts"]) > e["start_ts"] - timedelta(hours=6) for x in out["events"])
            if e["kind"] == "compressor_air_leak":
                leaks += 1
                leaks_found += hit
            else:
                failures += 1
                failures_found += hit
    assert failures_found == failures == 4
    assert leaks_found >= 5, f"found {leaks_found} of {leaks} simulated air leaks"
