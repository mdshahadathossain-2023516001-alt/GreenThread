"""OR-Tools peak-load scheduler."""
from datetime import date, datetime, time, timedelta, timezone

import numpy as np

from app.optimize.scheduler import Job, Tariff, slot, solve

from .conftest import FACTORY

PEAK = Tariff(peak_start=time(18), peak_end=time(20), peak_bdt_per_kwh=16, offpeak_bdt_per_kwh=10, demand_charge_bdt_per_kw=90)


def six_jobs() -> list[Job]:
    return [
        Job("w1", "Washing batch 1", 45, 90, time(6), None, time(18), "washer"),
        Job("w2", "Washing batch 2", 45, 60, time(6), None, time(18, 30), "washer"),
        Job("d1", "Dryer", 30, 120, time(6), None, time(18), "dryer", after_id="w1"),
        Job("b1", "Boiler run", 25, 60, time(4), time(23), time(19), "boiler"),
        Job("c1", "Compressor top-up", 22, 60, time(0), None, time(18), "comp", can_split=True),
        Job("p1", "Pump", 10, 30, time(0), None, time(19)),
    ]


def _blocks(job: Job, starts: list[int]) -> list[tuple[int, int]]:
    length = 1 if job.can_split else job.duration_min // 15
    return [(s, s + length) for s in starts]


def test_moves_every_movable_job_out_of_the_peak_window_and_lowers_the_peak():
    base = np.full(96, 100.0)
    jobs = six_jobs()
    r = solve(jobs, base, PEAK)
    assert r.status == "optimal"
    window = (slot(PEAK.peak_start), slot(PEAK.peak_end))
    for j in jobs:
        for a, b in _blocks(j, r.before[j.id]):
            assert a < window[1] and b > window[0], f"{j.name} starts in the window before"
        for a, b in _blocks(j, r.starts[j.id]):
            assert b <= window[0] or a >= window[1], f"{j.name} still overlaps the peak window"
    assert r.metrics["after"]["peak_kw"] < r.metrics["before"]["peak_kw"]
    assert r.metrics["after"]["cost_bdt"] < r.metrics["before"]["cost_bdt"]
    # moving load does not change the energy used
    assert r.metrics["after"]["energy_kwh"] == r.metrics["before"]["energy_kwh"]


def test_deadlines_machines_and_order_are_respected():
    base = np.full(96, 100.0)
    base[36:72] = 160                                   # busy day shift
    jobs = six_jobs()
    r = solve(jobs, base, PEAK)
    by_id = {j.id: j for j in jobs}
    for j in jobs:
        for a, b in _blocks(j, r.starts[j.id]):
            assert a >= slot(j.earliest_start) and b <= slot(j.deadline, end_of_day=True), f"{j.name} breaks its window"
    w1, w2 = _blocks(by_id["w1"], r.starts["w1"])[0], _blocks(by_id["w2"], r.starts["w2"])[0]
    assert w1[1] <= w2[0] or w2[1] <= w1[0], "two jobs on one washer overlap"
    assert r.starts["d1"][0] >= _blocks(by_id["w1"], r.starts["w1"])[0][1], "dryer starts before washing ends"
    assert len(r.starts["c1"]) == 4                     # 60 minutes as four 15-minute blocks


def test_impossible_deadline_is_infeasible_and_names_the_job():
    jobs = six_jobs() + [Job("x", "Night dye batch", 40, 180, time(1), time(2), time(1))]
    r = solve(jobs, np.full(96, 100.0), PEAK)
    assert r.status == "infeasible"
    assert r.infeasible_jobs == ["Night dye batch"] and "Night dye batch" in r.reason
    assert r.starts == r.before and r.after_kw == r.before_kw     # current order kept


def test_seed_factory_plan_lowers_peak_and_keeps_deadlines(client, headers, conn):
    r = client.post("/optimize/schedule", json={"factory_id": FACTORY}, headers=headers)
    assert r.status_code == 200, r.text
    plan = r.json()
    assert plan["status"] in ("optimal", "feasible"), plan
    assert plan["after"]["peak_kw"] < plan["before"]["peak_kw"], plan
    loads = {str(x["id"]): x for x in conn.execute(
        """select id, (extract(epoch from earliest_start) / 60)::int as es, (extract(epoch from deadline) / 60)::int as dl
             from public.flexible_loads where factory_id = %s""", (FACTORY,)).fetchall()}
    tz = timezone(timedelta(hours=6))                   # Asia/Dhaka
    day_start = datetime.fromisoformat(plan["date"] + "T00:00:00+06:00")
    for j in plan["jobs"]:
        load = loads[j["load_id"]]
        start_min = (datetime.fromisoformat(j["start_at"]).astimezone(tz) - day_start).total_seconds() / 60
        end_min = (datetime.fromisoformat(j["end_at"]).astimezone(tz) - day_start).total_seconds() / 60
        assert load["es"] <= start_min and end_min <= load["dl"], f"{j['name']} breaks its window"
    row = conn.execute("select status, solver_status, peak_kw_after, profile from public.schedules where id = %s",
                       (plan["schedule_id"],)).fetchone()
    assert row["status"] == "draft" and len(row["profile"]["after_kw"]) == 96
    n = conn.execute("select count(*) as n from public.schedule_jobs where schedule_id = %s", (plan["schedule_id"],)).fetchone()["n"]
    assert n == len(plan["jobs"])

    # a second run replaces the draft (one proposed plan per day)
    again = client.post("/optimize/schedule", json={"factory_id": FACTORY}, headers=headers).json()
    drafts = conn.execute("select count(*) as n from public.schedules where factory_id = %s and date = %s and status = 'draft'",
                          (FACTORY, again["date"])).fetchone()["n"]
    assert drafts == 1


def test_infeasible_load_returns_current_order_with_reason(client, headers, conn):
    conn.execute("""insert into public.flexible_loads (id, factory_id, name, power_kw, duration_min, earliest_start, deadline, usual_start)
                    values ('7b000000-0000-4000-8000-0000000000ff', %s, 'Impossible kiln', 20, 120, '15:00', '15:30', '15:00')""",
                 (FACTORY,))
    conn.commit()
    try:
        r = client.post("/optimize/schedule", json={"factory_id": FACTORY}, headers=headers).json()
        assert r["status"] == "infeasible" and r["infeasible_jobs"] == ["Impossible kiln"]
        assert r["after"] == r["before"] and "Impossible kiln" in r["reason"]
    finally:
        conn.execute("delete from public.flexible_loads where id = '7b000000-0000-4000-8000-0000000000ff'")
        conn.commit()


def test_accepted_plan_is_verified_against_next_day_readings(client, headers, conn):
    day = (datetime.now(timezone.utc) - timedelta(days=3)).date()
    sid = conn.execute(
        """insert into public.schedules (factory_id, date, status, solver_status, peak_kw_before, peak_kw_after)
           values (%s, %s, 'accepted', 'optimal', 100000, 90000) returning id""", (FACTORY, day)).fetchone()["id"]
    conn.commit()
    r = client.post("/jobs/verify-schedules", headers=headers)
    assert r.status_code == 200, r.text
    mine = [v for v in r.json()["verified"] if v["schedule_id"] == str(sid)]
    assert mine and mine[0]["actual_peak_kw"] > 0 and mine[0]["savings_confirmed"] is True
    row = conn.execute("select verified_at, savings_confirmed from public.schedules where id = %s", (sid,)).fetchone()
    assert row["verified_at"] is not None and row["savings_confirmed"]


def test_schedule_endpoint_requires_core_key(client):
    assert client.post("/optimize/schedule", json={"factory_id": FACTORY}).status_code == 401


def test_date_parameter(client, headers):
    d = (date.today() + timedelta(days=2)).isoformat()
    r = client.post("/optimize/schedule", json={"factory_id": FACTORY, "date": d}, headers=headers)
    assert r.status_code == 200 and r.json()["date"] == d
