"""BERC tariff classes in the scheduler and the bill check.

Rates come from the seeded tariff_templates rows (BERC order 2026/22); the demo
factory is MT-3 with a 300 kW sanctioned load. Factory B is switched to other classes
inside each test's transaction (rolled back afterwards).
"""
from __future__ import annotations

import random
import calendar
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from app.ingestion import bills
from app.optimize import tariff as tariffs
from app.optimize.scheduler import Job, build_schedule, solve

from .conftest import FACTORY, FACTORY_B

# tomorrow in Dhaka: the seed data ends now, so the week forecast covers the whole day
DAY = datetime.now(ZoneInfo("Asia/Dhaka")).date() + timedelta(days=1)
DAYS = calendar.monthrange(DAY.year, DAY.month)[1]
MT3 = {"flat": 12.85, "off": 11.56, "peak": 16.06, "demand": 90.00}


def mt3(conn, mode: str = "tou") -> tariffs.Tariff:
    conn.execute("update public.factories set tariff_class = 'MT-3', sanctioned_load_kw = 300, rate_mode = %s where id = %s",
                 (mode, FACTORY_B))
    return tariffs.for_factory(conn, FACTORY_B, DAY)


def ht3(conn, sanctioned: float = 10_000) -> tariffs.Tariff:
    conn.execute("update public.factories set tariff_class = 'HT-3', sanctioned_load_kw = %s, rate_mode = 'tou' where id = %s",
                 (sanctioned, FACTORY_B))
    return tariffs.for_factory(conn, FACTORY_B, DAY)


def run(jobs, base, t, **kw):
    r = solve(jobs, np.asarray(base, dtype=float), t, days_in_month=DAYS, time_limit_s=10, **kw)
    assert r.status in ("optimal", "feasible"), r.reason
    return r


# ---------------------------------------------------------------------------
# The tariff the scheduler and the bill check read
# ---------------------------------------------------------------------------
def test_demo_factory_resolves_to_the_seeded_mt3_class(conn):
    t = tariffs.for_factory(conn, FACTORY, DAY)
    assert (t.class_code, t.rate_mode, t.demand_basis, t.sanctioned_load_kw) == ("MT-3", "tou", "sanctioned_load", 300.0)
    assert (t.flat_bdt_per_kwh, t.offpeak_bdt_per_kwh, t.peak_bdt_per_kwh, t.demand_charge_bdt_per_kw) == (12.85, 11.56, 16.06, 90.0)
    assert (t.peak_start, t.peak_end) == (time(17), time(23))
    assert "28.01.0000.012.04.003.26.2521" in t.source
    assert tariffs.for_factory(conn, FACTORY, date(2026, 5, 31)) is None, "the June 2026 order does not apply before June"


# ---------------------------------------------------------------------------
# Scheduler: MT-3 (demand charge on the sanctioned load)
# ---------------------------------------------------------------------------
def test_mt3_lower_peak_without_moving_energy_out_of_peak_saves_nothing(conn):
    t = mt3(conn)
    # two 45 kW jobs stacked at 10:00 (off-peak); both must finish by 16:00, so no
    # energy can leave or enter 17:00-23:00
    jobs = [Job("a", "Washer", 45, 90, time(6), time(16), time(10), "washer"),
            Job("b", "Dryer", 45, 90, time(6), time(16), time(10), "dryer")]
    r = run(jobs, np.full(96, 100.0), t)
    assert r.metrics["peak_reduction_kw"] == pytest.approx(45.0), "the peak is shaved"
    assert r.metrics["saving_bdt"] == 0.0, "but MT-3 bills the sanctioned load, so no BDT is saved"
    assert r.metrics["energy_saving_bdt"] == 0.0 and r.metrics["demand_saving_bdt_day"] == 0.0
    b, a = r.metrics["before"], r.metrics["after"]
    assert b["demand_charge_bdt_month"] == a["demand_charge_bdt_month"] == pytest.approx(300 * MT3["demand"])
    assert b["demand_charge_bdt_day"] == pytest.approx(300 * MT3["demand"] / DAYS, abs=0.01)


def test_mt3_moving_100_kwh_from_peak_to_off_peak_saves_450_bdt(conn):
    t = mt3(conn)
    # 50 kW for 2 hours = 100 kWh, usually at 18:00 (peak); allowed from 06:00
    jobs = [Job("j", "Dye batch", 50, 120, time(6), None, time(18), "dyer")]
    r = run(jobs, np.full(96, 100.0), t)
    assert r.starts["j"][0] * 15 / 60 + 2 <= 17 or r.starts["j"][0] * 15 / 60 >= 23, "moved fully out of 17:00-23:00"
    assert r.metrics["saving_bdt"] == pytest.approx(100 * (MT3["peak"] - MT3["off"]), abs=0.011)   # 450.00
    assert r.metrics["saving_bdt"] == pytest.approx(450.0, abs=0.011)
    assert r.metrics["peak_reduction_kw"] == 0.0, "kW reported separately: this plan saves money, not peak"


def test_flat_rate_mode_moving_load_saves_nothing(conn):
    t = mt3(conn, "flat")
    assert t.flat and list(set(t.slot_rates(96))) == [MT3["flat"]]
    jobs = [Job("a", "Washer", 45, 90, time(6), None, time(18), "washer"),
            Job("b", "Dryer", 45, 90, time(6), None, time(18), "dryer")]
    r = run(jobs, np.full(96, 100.0), t)
    assert r.starts != r.before, "load is still moved to shave the peak"
    assert r.metrics["peak_reduction_kw"] > 0
    assert r.metrics["saving_bdt"] == 0.0 and r.metrics["energy_saving_bdt"] == 0.0


# ---------------------------------------------------------------------------
# Scheduler: HT-3 (demand on max(recorded, 0.8 x sanctioned))
# ---------------------------------------------------------------------------
def test_ht3_demand_charge_falls_only_down_to_80_percent_of_sanctioned_load(conn):
    t = ht3(conn, 10_000)
    assert t.demand_basis == tariffs.RECORDED_80
    assert t.demand_charge_month(9_500) == pytest.approx(9_500 * 90)
    assert t.demand_charge_month(8_000) == pytest.approx(8_000 * 90)
    assert t.demand_charge_month(6_000) == pytest.approx(8_000 * 90), "floored at 80% of 10,000 kW"

    jobs = [Job("a", "Line A", 1_000, 120, time(6), time(16), time(10), "a"),
            Job("b", "Line B", 1_000, 120, time(6), time(16), time(10), "b")]
    # peak 9,000 -> 8,000 kW: the whole 1,000 kW comes off the billed demand
    r = run(jobs, np.full(96, 7_000.0), t)
    assert r.metrics["peak_reduction_kw"] == pytest.approx(1_000)
    assert r.metrics["before"]["demand_charge_bdt_month"] == pytest.approx(9_000 * 90)
    assert r.metrics["after"]["demand_charge_bdt_month"] == pytest.approx(8_000 * 90)
    assert r.metrics["saving_bdt"] == pytest.approx(1_000 * 90 / DAYS, abs=0.011)

    # peak 8,000 -> 7,000 kW: below the 8,000 kW floor, so the demand charge does not move
    r = run(jobs, np.full(96, 6_000.0), t)
    assert r.metrics["peak_reduction_kw"] == pytest.approx(1_000)
    assert r.metrics["before"]["demand_charge_bdt_month"] == r.metrics["after"]["demand_charge_bdt_month"] == pytest.approx(8_000 * 90)
    assert r.metrics["saving_bdt"] == 0.0

    # peak 8,500 -> 7,500 kW: only the 500 kW above the floor is saved
    r = run(jobs, np.full(96, 6_500.0), t)
    assert r.metrics["demand_saving_bdt_day"] == pytest.approx(500 * 90 / DAYS, abs=0.011)


# ---------------------------------------------------------------------------
# No plan raises the peak
# ---------------------------------------------------------------------------
def test_a_cheaper_plan_that_would_raise_the_peak_is_refused(conn):
    t = mt3(conn)
    base = np.full(96, 200.0)
    base[68:96] = 50.0                     # busy until 17:00, quiet in the evening peak
    jobs = [Job("j", "Boiler run", 100, 120, time(0), None, time(18), "boiler")]
    # off-peak is 4.50 BDT/kWh cheaper, but any off-peak slot before 17:00 would lift the peak to 300 kW
    r = run(jobs, base, t, peak_weight=0)
    assert max(r.after_kw) <= max(r.before_kw) + 1e-9
    assert r.metrics["peak_reduction_kw"] >= 0


@pytest.mark.parametrize("seed", range(12))
def test_no_schedule_ever_raises_the_peak(conn, seed):
    rnd = random.Random(seed)
    t = (mt3(conn, rnd.choice(["tou", "flat"])) if seed % 3 else ht3(conn, rnd.choice([150, 400])))
    base = np.array([rnd.uniform(40, 160) for _ in range(24)]).repeat(4)
    jobs = []
    for i in range(rnd.randint(2, 5)):
        dur = rnd.choice([30, 60, 90, 120])
        es = rnd.randint(0, 14)
        jobs.append(Job(f"j{i}", f"Job {i}", rnd.choice([15, 30, 45, 60, 80]), dur, time(es), None,
                        time(rnd.randint(es, 21)), f"m{rnd.randint(0, 2)}", can_split=rnd.random() < 0.3))
    r = solve(jobs, base, t, peak_weight=rnd.choice([0.0, 0.5, 1.0, 5.0]), days_in_month=DAYS, time_limit_s=5)
    assert max(r.after_kw) <= max(r.before_kw) + 1e-9, "a plan raised the peak"
    assert r.metrics["peak_reduction_kw"] >= 0


def test_stored_schedules_report_kw_and_bdt_separately_and_never_raise_the_peak(conn):
    out = build_schedule(conn, FACTORY, DAY)
    assert out["after"]["peak_kw"] <= out["before"]["peak_kw"]
    assert out["peak_reduction_kw"] == pytest.approx(out["before"]["peak_kw"] - out["after"]["peak_kw"], abs=0.011)
    assert out["saving_bdt"] == pytest.approx(out["before"]["cost_bdt"] - out["after"]["cost_bdt"], abs=0.011)
    row = conn.execute("select profile, peak_kw_before, peak_kw_after, cost_bdt_before, cost_bdt_after from public.schedules "
                       "where id = %s", (out["schedule_id"],)).fetchone()
    p = row["profile"]
    assert p["tariff_class"] == "MT-3" and p["rate_mode"] == "tou" and p["demand_basis"] == "sanctioned_load"
    assert "peak_reduction_kw" in p and "saving_bdt" in p
    # MT-3: the demand part is the same on both sides, so the saving is the energy saving
    assert out["before"]["demand_charge_bdt_day"] == out["after"]["demand_charge_bdt_day"] == pytest.approx(300 * 90 / DAYS, abs=0.01)
    assert p["saving_bdt"] == pytest.approx(p["energy_saving_bdt"], abs=0.011)
    bad = conn.execute("select count(*) as n from public.schedules where peak_kw_after > peak_kw_before + 0.001").fetchone()["n"]
    assert bad == 0


# ---------------------------------------------------------------------------
# Bill check: energy + demand within 15% of the billed amount before VAT
# ---------------------------------------------------------------------------
def desco(**kw) -> bills.BillFields:
    f = {"provider": "DESCO", "period_start": "2026-11-01", "period_end": "2026-11-30", "energy_source": "grid_electricity",
         "quantity": 42_500, "unit": "kWh", "cost_bdt": 597_371.25, "confidence": 0.96, "peak_units": 11_250,
         "offpeak_units": 31_250, "energy_charge_bdt": 541_925.0, "demand_charge_bdt": 27_000.0, "max_demand_kw": 262}
    return bills.BillFields(**{**f, **kw})


def test_bill_energy_plus_demand_matches_the_mt3_tariff(conn):
    c = bills.tariff_check(conn, FACTORY, desco())
    # 11,250 x 16.06 + 31,250 x 11.56 = 541,925; 300 kW x 90 = 27,000
    assert c["ok"] and c["expected_bdt"] == [568_925.0, 568_925.0] and c["demand_charge_bdt"] == 27_000.0
    assert c["billed_before_vat_bdt"] == 568_925.0 and c["tariff_class"] == "MT-3"

    # the total with VAT plays no part: no VAT rate is assumed
    assert bills.tariff_check(conn, FACTORY, desco(cost_bdt=1.0))["ok"]
    # 14% over passes, 16% over fails
    assert bills.tariff_check(conn, FACTORY, desco(energy_charge_bdt=568_925 * 1.14 - 27_000))["ok"]
    bad = bills.tariff_check(conn, FACTORY, desco(energy_charge_bdt=568_925 * 1.16 - 27_000))
    assert not bad["ok"] and bad["issue"] == "amount_does_not_match_tariff"

    # without the peak/off-peak split: a range from all units off-peak to all at peak
    c = bills.tariff_check(conn, FACTORY, desco(peak_units=None, offpeak_units=None))
    assert c["energy_charge_bdt"] == [pytest.approx(42_500 * 11.56), pytest.approx(42_500 * 16.06)] and c["ok"]


def test_bill_without_charge_lines_or_tariff_goes_to_review(conn):
    c = bills.tariff_check(conn, FACTORY, desco(energy_charge_bdt=None, demand_charge_bdt=None))
    assert not c["ok"] and c["issue"] == "no_pre_vat_amount_to_check"
    conn.execute("update public.factories set tariff_class = null where id = %s", (FACTORY_B,))
    assert bills.tariff_check(conn, FACTORY_B, desco())["issue"] == "no_tariff_to_check"
    conn.execute("update public.factories set tariff_class = 'MT-3', sanctioned_load_kw = null where id = %s", (FACTORY_B,))
    assert bills.tariff_check(conn, FACTORY_B, desco())["issue"] == "no_sanctioned_load_to_check"


def test_bill_check_ht3_and_flat(conn):
    ht3(conn, 10_000)
    f = desco(quantity=3_000_000, peak_units=None, offpeak_units=None, max_demand_kw=None)
    assert bills.tariff_check(conn, FACTORY_B, f)["issue"] == "no_recorded_demand_to_check"
    # recorded 6,000 kW is below 80% of 10,000: billed on 8,000 kW
    energy = 1_000_000 * 15.93 + 2_000_000 * 11.47
    f = desco(quantity=3_000_000, peak_units=1_000_000, offpeak_units=2_000_000, max_demand_kw=6_000,
              energy_charge_bdt=energy, demand_charge_bdt=8_000 * 90)
    c = bills.tariff_check(conn, FACTORY_B, f)
    assert c["ok"] and c["demand_charge_bdt"] == 720_000.0

    mt3(conn, "flat")
    c = bills.tariff_check(conn, FACTORY_B, desco(energy_charge_bdt=42_500 * 12.85))
    assert c["ok"] and c["energy_charge_bdt"] == [pytest.approx(42_500 * 12.85)] * 2


def test_confident_matching_bill_is_approved_and_mismatch_is_reviewed(conn, fake_ai, monkeypatch):
    monkeypatch.setenv("BILL_LLM", "on")
    reply = {"utility": "DESCO", "account_no_last4": "4821", "period_start": "2026-07-01", "period_end": "2026-07-31",
             "units": 42_500, "unit": "kWh", "amount_bdt": 597_371.25, "energy_charge_bdt": 541_925.0,
             "demand_charge_bdt": 27_000.0, "peak_units": 11_250, "offpeak_units": 31_250, "max_demand_kw": 262,
             "confidence": 0.96}
    fake_ai.script = lambda p: reply

    def upload(tag: bytes):
        bid = conn.execute("insert into public.bills (factory_id, file_path) values (%s, 'x.pdf') returning id::text as id",
                           (FACTORY,)).fetchone()["id"]
        return bills.apply_to_bill(conn, bid, b"%PDF-1.4 " + tag, "application/pdf")

    out = upload(b"july")
    assert out["status"] == "approved" and out["tariff_check"]["ok"], out["issues"]
    reply.update(period_start="2026-08-01", period_end="2026-08-31", energy_charge_bdt=700_000.0)
    out = upload(b"august")
    assert out["status"] == "pending_review" and "amount_does_not_match_tariff" in out["issues"]
