"""BERC tariff rules shared by the scheduler and the bill check.

Energy charge
  rate_mode 'tou'   peak rate inside the peak window (17:00-23:00), off-peak rate outside
  rate_mode 'flat'  the class's flat rate for every kWh

Demand charge (BDT per kW per month), by the class's demand_basis
  sanctioned_load                         sanctioned_load_kw x rate (LT and MT classes).
                                          Moving load never changes it.
  max_of_recorded_and_80pct_sanctioned    max(recorded peak kW, 0.8 x sanctioned_load_kw) x rate
                                          (HT and EHT). A lower peak lowers it only down to
                                          80% of the sanctioned load.

A factory's tariff is its active tariffs row (its own rates or a template it picked,
through effective_tariffs) or, without one, the BERC template for its tariff_class.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, time

import numpy as np

SANCTIONED = "sanctioned_load"
RECORDED_80 = "max_of_recorded_and_80pct_sanctioned"
FLOOR_SHARE = 0.8          # HT/EHT: billed demand is at least 80% of the sanctioned load
SLOT_MINUTES = 15


@dataclass
class Tariff:
    peak_start: time = time(17)
    peak_end: time = time(23)
    peak_bdt_per_kwh: float = 14.0
    offpeak_bdt_per_kwh: float = 10.5
    demand_charge_bdt_per_kw: float = 0.0          # BDT per kW per month
    id: str | None = None
    name: str = "flat"
    flat_bdt_per_kwh: float | None = None
    demand_basis: str = SANCTIONED
    sanctioned_load_kw: float | None = None
    rate_mode: str = "tou"                          # 'tou' or 'flat'
    class_code: str | None = None
    source: str | None = None

    @property
    def flat(self) -> bool:
        return self.rate_mode == "flat" and self.flat_bdt_per_kwh is not None

    # -- energy -----------------------------------------------------------
    def slot_rates(self, n: int, slot_minutes: int = SLOT_MINUTES) -> np.ndarray:
        """BDT per kWh for each slot of the day."""
        if self.flat:
            return np.full(n, float(self.flat_bdt_per_kwh))
        ps, pe = slot_index(self.peak_start, slot_minutes), slot_index(self.peak_end, slot_minutes, end_of_day=True)
        idx = np.arange(n)
        in_peak = (idx >= ps) & (idx < pe) if ps <= pe else (idx >= ps) | (idx < pe)
        return np.where(in_peak, self.peak_bdt_per_kwh, self.offpeak_bdt_per_kwh)

    def energy_charge(self, kwh: float, peak_kwh: float | None = None, offpeak_kwh: float | None = None) -> tuple[float, float]:
        """(lowest, highest) energy charge for a bill. With the peak/off-peak split it
        is exact; without it, all units at the off-peak rate to all at the peak rate."""
        if self.flat:
            v = kwh * float(self.flat_bdt_per_kwh)
            return v, v
        if peak_kwh is not None and offpeak_kwh is not None:
            v = peak_kwh * self.peak_bdt_per_kwh + offpeak_kwh * self.offpeak_bdt_per_kwh
            return v, v
        lo, hi = sorted((self.offpeak_bdt_per_kwh, self.peak_bdt_per_kwh))
        return kwh * lo, kwh * hi

    # -- demand -----------------------------------------------------------
    def billed_demand_kw(self, recorded_peak_kw: float | None) -> float | None:
        """The kW the demand charge is billed on; None when it cannot be known."""
        if self.demand_basis == SANCTIONED:
            return self.sanctioned_load_kw
        if recorded_peak_kw is None:
            return None
        if self.sanctioned_load_kw is None:
            return recorded_peak_kw
        return max(recorded_peak_kw, FLOOR_SHARE * self.sanctioned_load_kw)

    def demand_charge_month(self, recorded_peak_kw: float | None) -> float | None:
        kw = self.billed_demand_kw(recorded_peak_kw)
        return None if kw is None else kw * self.demand_charge_bdt_per_kw

    @property
    def demand_depends_on_peak(self) -> bool:
        return self.demand_basis == RECORDED_80 and self.demand_charge_bdt_per_kw > 0


def slot_index(t: time | None, slot_minutes: int = SLOT_MINUTES, end_of_day: bool = False) -> int:
    n = 24 * 60 // slot_minutes
    if t is None or (end_of_day and t == time(0)):
        return n
    return min(n, (t.hour * 60 + t.minute) // slot_minutes)


def _t(minutes: int | None) -> time | None:
    if minutes is None or minutes >= 24 * 60:
        return None
    return time(minutes // 60, minutes % 60)


def _template(conn, class_code: str, on: date) -> dict | None:
    return conn.execute(
        """select id::text as id, name, class_code, peak_rate, offpeak_rate, flat_rate, demand_charge, demand_basis,
                  coalesce(source_reference, source_url) as source,
                  (extract(epoch from peak_start) / 60)::int as ps, (extract(epoch from peak_end) / 60)::int as pe
             from public.tariff_templates where class_code = %s and effective_from <= %s
            order by effective_from desc limit 1""", (class_code, on)).fetchone()


def for_factory(conn, factory_id: str, on: date | None = None) -> Tariff | None:
    """The factory's tariff on a day, or None when it has neither a tariff nor a class."""
    on = on or date.today()
    f = conn.execute("select sanctioned_load_kw, tariff_class, rate_mode from public.factories where id = %s",
                     (factory_id,)).fetchone()
    if f is None:
        return None
    sanctioned = float(f["sanctioned_load_kw"]) if f["sanctioned_load_kw"] is not None else None
    cls = _template(conn, f["tariff_class"], on) if f["tariff_class"] else None
    r = conn.execute(
        """select id::text as id, coalesce(template_name, name) as name, peak_bdt_per_kwh, offpeak_bdt_per_kwh,
                  demand_charge_bdt_per_kw, flat_bdt_per_kwh, demand_basis, template_class_code,
                  coalesce(template_source_reference, template_source_url) as source,
                  (extract(epoch from peak_start) / 60)::int as ps, (extract(epoch from peak_end) / 60)::int as pe
             from public.effective_tariffs where factory_id = %s and active and valid_from <= %s
            order by valid_from desc limit 1""", (factory_id, on)).fetchone()
    if r and r["peak_bdt_per_kwh"] is not None and r["offpeak_bdt_per_kwh"] is not None:
        # the factory's own row (or the template it picked); class rules fill what the row lacks
        return Tariff(_t(r["ps"]) or time(0), _t(r["pe"]) or time(0), float(r["peak_bdt_per_kwh"]),
                      float(r["offpeak_bdt_per_kwh"]), float(r["demand_charge_bdt_per_kw"] or 0), r["id"], r["name"],
                      flat_bdt_per_kwh=_num(r["flat_bdt_per_kwh"], cls and cls["flat_rate"]),
                      demand_basis=r["demand_basis"] or (cls["demand_basis"] if cls else SANCTIONED),
                      sanctioned_load_kw=sanctioned, rate_mode=f["rate_mode"],
                      class_code=r["template_class_code"] or f["tariff_class"], source=r["source"] or (cls and cls["source"]))
    if cls:
        return Tariff(_t(cls["ps"]) or time(0), _t(cls["pe"]) or time(0), float(cls["peak_rate"]), float(cls["offpeak_rate"]),
                      float(cls["demand_charge"] or 0), None, cls["name"], flat_bdt_per_kwh=_num(cls["flat_rate"]),
                      demand_basis=cls["demand_basis"], sanctioned_load_kw=sanctioned, rate_mode=f["rate_mode"],
                      class_code=cls["class_code"], source=cls["source"])
    return None


def _num(*values) -> float | None:
    for v in values:
        if v is not None:
            return float(v)
    return None
