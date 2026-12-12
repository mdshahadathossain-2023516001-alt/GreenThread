"""Peak-load scheduler (Google OR-Tools CP-SAT) on a 15-minute grid for one day.

Moves flexible jobs (washing batches, dryers, boiler runs, compressor
top-ups) to slots that lower the factory's peak demand and energy cost; every
job still runs inside [earliest_start, deadline].

Model
  variables   one start slot per job, as a one-hot choice over its window, tied to
              a fixed-length interval variable; a job that can_split runs as
              separate 15-minute blocks
  base load   the XGBoost forecast for each slot (minus the flexible jobs at their
              usual times, which the forecast already contains)
  constraints jobs inside their window; jobs on one machine never overlap
              (AddNoOverlap); optional precedence (washing before drying)
  peak        integer peak >= base + scheduled jobs in every slot, and
              peak <= the unscheduled baseline (every job at its usual time): no plan
              may raise the peak
  objective   energy cost at the tariff (peak/off-peak rates for rate_mode 'tou', the
              flat rate for 'flat'), in money
              + for HT/EHT classes the day's share of the demand charge on
                max(peak, 0.8 x sanctioned load), in money
              + peak_weight x PEAK_WEIGHT_BDT_PER_KW x peak kW for every class: a
                weighted, non-money term that keeps peak-shaving on even where the
                demand charge does not depend on the peak (LT and MT: sanctioned load)
              + a tiny penalty per moved job so unchanged jobs stay put
  limits      20 s; with no feasible plan the current order is returned with a reason

Costs (cost_bdt before and after) follow the BERC rules in tariff.py: the energy
charge plus the day's share of the month's demand charge (sanctioned load x rate for
LT/MT, unchanged by any plan; max(recorded peak, 0.8 x sanctioned) x rate for
HT/EHT). Peak reduction is reported in kW, separately from the BDT saving.
"""
from __future__ import annotations

import calendar
import math
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import numpy as np
from ortools.sat.python import cp_model

from . import tariff as tariffs
from .tariff import Tariff

SLOT_MINUTES = 15
TIME_LIMIT_S = 20.0
KW_SCALE = 10        # solver works in 0.1 kW
BDT_SCALE = 100      # and in paisa
# weight of peak kW in the objective, per unit of peak_weight: a planning preference
# expressed in BDT-equivalent per kW, not a charge on any bill
PEAK_WEIGHT_BDT_PER_KW = 10.0


@dataclass
class Job:
    id: str
    name: str
    power_kw: float
    duration_min: int
    earliest_start: time
    deadline: time | None          # None = end of day (24:00)
    usual_start: time
    machine_id: str | None = None
    can_split: bool = False
    after_id: str | None = None
    line_id: str | None = None


@dataclass
class Result:
    status: str                       # optimal, feasible, infeasible
    reason: str | None
    starts: dict[str, list[int]]      # job id -> start slot of each block
    before: dict[str, list[int]]
    base_kw: list[float]
    before_kw: list[float]
    after_kw: list[float]
    metrics: dict = field(default_factory=dict)
    infeasible_jobs: list[str] = field(default_factory=list)


def slot(t: time | None, slot_minutes: int = SLOT_MINUTES, end_of_day: bool = False) -> int:
    return tariffs.slot_index(t, slot_minutes, end_of_day)


def rates(tariff: Tariff, n: int, slot_minutes: int = SLOT_MINUTES) -> np.ndarray:
    """BDT per kWh per slot: peak/off-peak for rate_mode 'tou', the flat rate for 'flat'."""
    return tariff.slot_rates(n, slot_minutes)


def _blocks(job: Job, slot_minutes: int) -> int:
    return math.ceil(job.duration_min / slot_minutes)


def job_profile(jobs: list[Job], starts: dict[str, list[int]], n: int, slot_minutes: int = SLOT_MINUTES) -> np.ndarray:
    kw = np.zeros(n)
    for j in jobs:
        blocks = starts[j.id]
        length = 1 if j.can_split else _blocks(j, slot_minutes)
        for s in blocks:
            kw[s:s + length] += j.power_kw
    return kw


def usual_starts(jobs: list[Job], n: int, slot_minutes: int = SLOT_MINUTES) -> dict[str, list[int]]:
    """The current order: each job at its usual start (kept inside the day)."""
    out = {}
    for j in jobs:
        d = _blocks(j, slot_minutes)
        s = max(0, min(slot(j.usual_start, slot_minutes), n - d))
        out[j.id] = list(range(s, s + d)) if j.can_split else [s]
    return out


def evaluate(base_kw: np.ndarray, flex_kw: np.ndarray, tariff: Tariff, grid_kg_per_kwh: float,
             slot_minutes: int = SLOT_MINUTES, days_in_month: int = 30) -> dict:
    """A day's load priced by the BERC rules. cost_bdt = energy charge + the day's
    share of the month's demand charge, taking this day's peak as the recorded peak."""
    total = base_kw + flex_kw
    kwh = total * slot_minutes / 60
    rate = tariff.slot_rates(len(total), slot_minutes)
    energy_cost = float((kwh * rate).sum())
    peak = float(total.max())
    billed_kw = tariff.billed_demand_kw(peak)
    demand_month = float(billed_kw * tariff.demand_charge_bdt_per_kw) if billed_kw is not None else 0.0
    demand_day = demand_month / days_in_month
    return {"peak_kw": round(peak, 2), "energy_kwh": round(float(kwh.sum()), 2),
            "energy_cost_bdt": round(energy_cost, 2),
            "demand_kw_billed": None if billed_kw is None else round(float(billed_kw), 2),
            "demand_charge_bdt_month": round(demand_month, 2), "demand_charge_bdt_day": round(demand_day, 2),
            "cost_bdt": round(energy_cost + demand_day, 2),
            "kg_co2e": round(float(kwh.sum() * grid_kg_per_kwh), 2)}


def savings(before: dict, after: dict) -> dict:
    """Peak reduction in kW, reported separately from the money saved."""
    return {"peak_reduction_kw": round(before["peak_kw"] - after["peak_kw"], 2),
            "saving_bdt": round(before["cost_bdt"] - after["cost_bdt"], 2),
            "energy_saving_bdt": round(before["energy_cost_bdt"] - after["energy_cost_bdt"], 2),
            "demand_saving_bdt_day": round(before["demand_charge_bdt_day"] - after["demand_charge_bdt_day"], 2)}


def window_problems(jobs: list[Job], n: int, slot_minutes: int = SLOT_MINUTES) -> list[str]:
    bad = []
    for j in jobs:
        es, le = slot(j.earliest_start, slot_minutes), slot(j.deadline, slot_minutes, end_of_day=True)
        if le - es < _blocks(j, slot_minutes):
            bad.append(j.name)
    return bad


def solve(jobs: list[Job], base_kw: list[float] | np.ndarray, tariff: Tariff, *, peak_weight: float = 1.0,
          grid_kg_per_kwh: float = 0.62, slot_minutes: int = SLOT_MINUTES, time_limit_s: float = TIME_LIMIT_S,
          days_in_month: int = 30) -> Result:
    base = np.asarray(base_kw, dtype=float)
    n = len(base)
    rate = rates(tariff, n, slot_minutes)
    before = usual_starts(jobs, n, slot_minutes)
    before_kw = job_profile(jobs, before, n, slot_minutes)
    before_m = evaluate(base, before_kw, tariff, grid_kg_per_kwh, slot_minutes, days_in_month)

    def keep_current(status: str, reason: str, culprits: list[str] | None = None) -> Result:
        return Result(status, reason, before, before, base.round(3).tolist(), (base + before_kw).round(3).tolist(),
                      (base + before_kw).round(3).tolist(),
                      {"before": before_m, "after": before_m, **savings(before_m, before_m)}, infeasible_jobs=culprits or [])

    bad = window_problems(jobs, n, slot_minutes)
    if bad:
        return keep_current("infeasible", "the window between earliest start and deadline is shorter than the job: "
                            + ", ".join(bad), bad)

    m = cp_model.CpModel()
    load = [[] for _ in range(n)]            # (power, bool var) terms per slot
    cost_terms, move_terms = [], []
    intervals_by_machine: dict[str, list] = {}
    first_start, last_end, start_vars = {}, {}, {}
    hours = slot_minutes / 60
    for j in jobs:
        es, le = slot(j.earliest_start, slot_minutes), slot(j.deadline, slot_minutes, end_of_day=True)
        d = _blocks(j, slot_minutes)
        p = int(round(j.power_kw * KW_SCALE))
        length = 1 if j.can_split else d
        pieces = d if j.can_split else 1
        starts_vars, ends_vars = [], []
        for c in range(pieces):
            lo, hi = es + (c if j.can_split else 0), le - length - ((pieces - 1 - c) if j.can_split else 0)
            choice = {t: m.NewBoolVar(f"{j.id}_{c}_{t}") for t in range(lo, hi + 1)}
            m.AddExactlyOne(choice.values())
            start = m.NewIntVar(lo, hi, f"start_{j.id}_{c}")
            m.Add(start == sum(t * v for t, v in choice.items()))
            end = m.NewIntVar(lo + length, hi + length, f"end_{j.id}_{c}")
            iv = m.NewIntervalVar(start, length, end, f"iv_{j.id}_{c}")
            if j.machine_id:
                intervals_by_machine.setdefault(j.machine_id, []).append(iv)
            for t, v in choice.items():
                for s in range(t, t + length):
                    load[s].append((p, v))
                cost_terms.append(int(round(j.power_kw * hours * rate[t:t + length].sum() * BDT_SCALE)) * v)
            usual = before[j.id][c]
            if usual in choice:
                move_terms.append(1 - choice[usual])
            else:
                move_terms.append(1)
            starts_vars.append(start)
            ends_vars.append(end)
        if j.can_split:
            for a, b in zip(starts_vars, starts_vars[1:]):
                m.Add(b > a)                      # blocks in order (removes symmetric solutions)
        first_start[j.id], last_end[j.id] = starts_vars[0], ends_vars[-1]
        start_vars[j.id] = starts_vars

    for ivs in intervals_by_machine.values():
        if len(ivs) > 1:
            m.AddNoOverlap(ivs)
    for j in jobs:
        if j.after_id and j.after_id in first_start:
            m.Add(first_start[j.id] >= last_end[j.after_id])

    base_int = [int(math.ceil(b * KW_SCALE)) for b in base]
    peak = m.NewIntVar(0, int(max(base_int) + sum(int(round(j.power_kw * KW_SCALE)) for j in jobs)) + 1, "peak")
    for s in range(n):
        m.Add(peak >= base_int[s] + sum(p * v for p, v in load[s]))
    # no plan may raise the peak above the unscheduled baseline (every job at its usual time)
    usual_int = [base_int[s] for s in range(n)]
    for j in jobs:
        p = int(round(j.power_kw * KW_SCALE))
        length = 1 if j.can_split else _blocks(j, slot_minutes)
        for st in before[j.id]:
            for s in range(st, min(n, st + length)):
                usual_int[s] += p
    m.Add(peak <= max(usual_int))

    objective = [sum(cost_terms), sum(move_terms)]
    # weighted, non-money peak term for every class (paisa-equivalent per 0.1 kW)
    peak_coef = int(round(peak_weight * PEAK_WEIGHT_BDT_PER_KW * BDT_SCALE / KW_SCALE))
    objective.append(peak_coef * peak)
    # HT/EHT: the demand charge itself depends on the peak, above 80% of the sanctioned load
    if tariff.demand_depends_on_peak:
        floor = int(math.ceil(tariffs.FLOOR_SHARE * tariff.sanctioned_load_kw * KW_SCALE)) if tariff.sanctioned_load_kw else 0
        billed = m.NewIntVar(0, max(floor, int(max(usual_int))) + 1, "billed_demand")
        m.Add(billed >= peak)
        m.Add(billed >= floor)
        objective.append(int(round(tariff.demand_charge_bdt_per_kw / days_in_month * BDT_SCALE / KW_SCALE)) * billed)
    m.Minimize(sum(objective))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_s
    solver.parameters.num_search_workers = 8
    solver.parameters.random_seed = 0
    status = solver.Solve(m)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        machines = {}
        for j in jobs:
            if j.machine_id:
                machines.setdefault(j.machine_id, []).append(j)
        crowded = [name for js in machines.values() for name in [x.name for x in js]
                   if sum(_blocks(x, slot_minutes) for x in js) > n]
        why = "no plan meets every deadline, machine and order constraint"
        if status == cp_model.UNKNOWN:
            why = f"no plan found within {time_limit_s:.0f} s"
        return keep_current("infeasible", why + "; the current order is kept", crowded or [j.name for j in jobs if j.after_id])

    after = {j.id: sorted(solver.Value(v) for v in start_vars[j.id]) for j in jobs}
    after_kw = job_profile(jobs, after, n, slot_minutes)
    if (base + after_kw).max() > (base + before_kw).max() + 1e-9:
        # rounding to 0.1 kW in the solver must never let a plan raise the real peak
        return keep_current("feasible", "no plan lowers cost without raising the peak; the current order is kept")
    after_m = evaluate(base, after_kw, tariff, grid_kg_per_kwh, slot_minutes, days_in_month)
    return Result("optimal" if status == cp_model.OPTIMAL else "feasible", None, after, before,
                  base.round(3).tolist(), (base + before_kw).round(3).tolist(), (base + after_kw).round(3).tolist(),
                  {"before": before_m, "after": after_m, **savings(before_m, after_m),
                   "solve_seconds": round(solver.WallTime(), 3), "objective": solver.ObjectiveValue()})


# ---------------------------------------------------------------------------
# Database side
# ---------------------------------------------------------------------------
def _local_day_bounds(day: date, tz: str) -> tuple[datetime, datetime]:
    z = ZoneInfo(tz)
    start = datetime.combine(day, time(0), z)
    return start, datetime.combine(day + timedelta(days=1), time(0), z)


def _t(minutes: int | None) -> time | None:
    """Minutes after midnight -> time; 24:00 (end of day) -> None."""
    if minutes is None or minutes >= 24 * 60:
        return None
    return time(minutes // 60, minutes % 60)


def load_jobs(conn, factory_id: str) -> list[Job]:
    # times as minutes: Postgres allows 24:00, Python's time does not
    rows = conn.execute(
        """select id::text, name, power_kw, duration_min, machine_id, can_split, after_load_id::text as after_id, line_id::text,
                  (extract(epoch from earliest_start) / 60)::int as es, (extract(epoch from deadline) / 60)::int as dl,
                  (extract(epoch from usual_start) / 60)::int as us
             from public.flexible_loads where factory_id = %s and active order by name""", (factory_id,)).fetchall()
    return [Job(id=r["id"], name=r["name"], power_kw=float(r["power_kw"]), duration_min=int(r["duration_min"]),
                earliest_start=_t(r["es"]) or time(0), deadline=_t(r["dl"]), usual_start=_t(r["us"]) or time(0),
                machine_id=r["machine_id"], can_split=r["can_split"], after_id=r["after_id"], line_id=r["line_id"])
            for r in rows]


def _time_text(t: time) -> str:
    return t.strftime("%H:%M")


def load_tariff(conn, factory_id: str, settings: dict, day: date | None = None) -> tuple[Tariff, str | None]:
    """The factory's tariff (its own rates, a template it picked, or its BERC class),
    else a flat rate from its settings with a note."""
    t = tariffs.for_factory(conn, factory_id, day)
    if t is not None:
        notes = []
        if t.rate_mode == "flat" and t.flat_bdt_per_kwh is None:
            notes.append("rate mode is flat but the tariff has no flat rate: peak and off-peak rates were used")
        if t.demand_charge_bdt_per_kw and t.sanctioned_load_kw is None:
            notes.append("sanctioned load is not set: the demand charge could not be priced")
        return t, "; ".join(notes) or None
    flat = float((settings or {}).get("tariff_bdt_per_kwh") or 10.0)
    return Tariff(time(17), time(23), flat, flat, 0.0, None, "flat (no tariff entered)", flat_bdt_per_kwh=flat, rate_mode="flat"), \
        "no tariff entered: a flat rate was used; add your tariff in Settings for cost-aware plans"


def base_load_kw(conn, factory_id: str, start: datetime, end: datetime, n: int) -> tuple[np.ndarray, str | None]:
    """Forecast kW per slot (hourly kWh = average kW across the hour)."""
    rows = conn.execute(
        """select hour, sum(kwh_forecast) as kwh, max(model_id::text) as model_id from public.forecasts
            where factory_id = %s and hour >= %s and hour < %s group by hour order by hour""",
        (factory_id, start, end)).fetchall()
    if len(rows) < 24:
        return np.array([]), None
    per_slot = n // 24
    hourly = np.array([float(r["kwh"]) for r in rows[:24]])
    return np.repeat(hourly, per_slot), rows[0]["model_id"]


def build_schedule(conn, factory_id: str, day: date | None = None, peak_weight: float = 1.0) -> dict:
    from ..ml import data, forecast

    f = data.factory(conn, factory_id)
    tz = f["timezone"]
    day = day or (datetime.now(ZoneInfo(tz)).date() + timedelta(days=1))
    jobs = load_jobs(conn, factory_id)
    if not jobs:
        return {"status": "no_loads", "factory_id": factory_id, "date": day.isoformat(),
                "reason": "no active flexible loads; add them in Settings"}
    start, end = _local_day_bounds(day, tz)
    n = 24 * 60 // SLOT_MINUTES
    forecast_kw, model_id = base_load_kw(conn, factory_id, start, end, n)
    if forecast_kw.size == 0:
        forecast.forecast(conn, factory_id, "week")
        forecast_kw, model_id = base_load_kw(conn, factory_id, start, end, n)
    if forecast_kw.size == 0:
        raise LookupError(f"no load forecast covers {day.isoformat()}")
    tariff, tariff_note = load_tariff(conn, factory_id, f["settings"], day)
    grid = data.factor(conn, f["country"], "grid_electricity", "kWh", day) or {"kg": 0.62}

    # the forecast already contains the flexible jobs at their usual times
    usual_kw = job_profile(jobs, usual_starts(jobs, n), n)
    usual_hourly = usual_kw.reshape(24, -1).mean(axis=1).repeat(n // 24)
    base = np.clip(forecast_kw - usual_hourly, 0, None)
    res = solve(jobs, base, tariff, peak_weight=peak_weight, grid_kg_per_kwh=float(grid["kg"]),
                days_in_month=calendar.monthrange(day.year, day.month)[1])

    reason = "; ".join(x for x in (res.reason, tariff_note) if x) or None
    b, a = res.metrics["before"], res.metrics["after"]
    slot_ts = [start + timedelta(minutes=SLOT_MINUTES * i) for i in range(n)]
    profile = {"slot_minutes": SLOT_MINUTES, "start": start.isoformat(), "base_kw": res.base_kw,
               "before_kw": res.before_kw, "after_kw": res.after_kw,
               "peak_window": [tariff.peak_start.isoformat(), tariff.peak_end.isoformat()],
               "tariff": tariff.name, "tariff_class": tariff.class_code, "rate_mode": tariff.rate_mode,
               "demand_basis": tariff.demand_basis, "sanctioned_load_kw": tariff.sanctioned_load_kw,
               "tariff_source": tariff.source, "energy_kwh": a["energy_kwh"], "infeasible_jobs": res.infeasible_jobs,
               "solve_seconds": res.metrics.get("solve_seconds"),
               # kW and BDT reported separately: a lower peak need not save money
               "peak_reduction_kw": res.metrics["peak_reduction_kw"], "saving_bdt": res.metrics["saving_bdt"],
               "energy_saving_bdt": res.metrics["energy_saving_bdt"],
               "demand_saving_bdt_day": res.metrics["demand_saving_bdt_day"]}
    conn.execute("delete from public.schedules where factory_id = %s and date = %s and status = 'draft'", (factory_id, day))
    sched = conn.execute(
        """insert into public.schedules (factory_id, date, solver_status, reason, tariff_id, forecast_model_id, peak_weight,
                  slot_minutes, peak_kw_before, peak_kw_after, cost_bdt_before, cost_bdt_after, kg_co2e_before, kg_co2e_after, profile)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb) returning id::text""",
        (factory_id, day, res.status, reason, tariff.id, model_id, peak_weight, SLOT_MINUTES, b["peak_kw"], a["peak_kw"],
         b["cost_bdt"], a["cost_bdt"], b["kg_co2e"], a["kg_co2e"], _json(profile))).fetchone()["id"]

    planned = []
    for j in jobs:
        length = 1 if j.can_split else _blocks(j, SLOT_MINUTES)
        moved = res.starts[j.id] != res.before[j.id]
        for s, u in zip(res.starts[j.id], res.before[j.id]):
            planned.append((sched, factory_id, j.id, j.name, j.power_kw, slot_ts[s],
                            slot_ts[s] + timedelta(minutes=SLOT_MINUTES * length), slot_ts[u], moved))
    with conn.cursor() as cur:
        cur.executemany(
            """insert into public.schedule_jobs (schedule_id, factory_id, load_id, name, power_kw, start_at, end_at, usual_start_at, moved)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s)""", planned)
    return {"schedule_id": sched, "factory_id": factory_id, "date": day.isoformat(), "status": res.status,
            "reason": reason, "infeasible_jobs": res.infeasible_jobs, "before": b, "after": a,
            "peak_reduction_kw": res.metrics["peak_reduction_kw"], "saving_bdt": res.metrics["saving_bdt"],
            "jobs": [{"load_id": p[2], "name": p[3], "power_kw": p[4], "start_at": p[5].isoformat(),
                      "end_at": p[6].isoformat(), "usual_start_at": p[7].isoformat(), "moved": p[8]} for p in planned]}


def _json(v) -> str:
    import json

    return json.dumps(v, default=str)


def verify_schedules(conn, today: date | None = None) -> list[dict]:
    """After an accepted day has passed, compare its metered 15-minute peak with the plan.
    Savings are confirmed only when the measured peak is below the 'before' peak."""
    rows = conn.execute(
        """select s.id::text, s.factory_id::text, s.date, s.peak_kw_before, s.peak_kw_after, f.timezone
             from public.schedules s join public.factories f on f.id = s.factory_id
            where s.status = 'accepted' and s.verified_at is null and s.date < coalesce(%s, (now() at time zone f.timezone)::date)""",
        (today,)).fetchall()
    out = []
    for r in rows:
        start, end = _local_day_bounds(r["date"], r["timezone"])
        peak = conn.execute(
            """select max(kw) as kw, count(*) as slots from (
                 select date_bin('15 minutes', rd.ts, %s) as slot, sum(rd.value) * 4 as kw
                   from public.readings rd join public.meters m on m.id = rd.meter_id
                  where m.factory_id = %s and m.energy_source = 'grid_electricity' and rd.ts >= %s and rd.ts < %s
                  group by 1) q""", (start, r["factory_id"], start, end)).fetchone()
        if not peak or not peak["kw"] or peak["slots"] < 80:     # wait for (almost) a full day of readings
            continue
        confirmed = float(peak["kw"]) < float(r["peak_kw_before"])
        conn.execute("update public.schedules set actual_peak_kw = %s, verified_at = now(), savings_confirmed = %s where id = %s",
                     (float(peak["kw"]), confirmed, r["id"]))
        out.append({"schedule_id": r["id"], "date": r["date"].isoformat(), "actual_peak_kw": round(float(peak["kw"]), 2),
                    "peak_kw_before": r["peak_kw_before"], "peak_kw_after": r["peak_kw_after"], "savings_confirmed": confirmed})
    return out
