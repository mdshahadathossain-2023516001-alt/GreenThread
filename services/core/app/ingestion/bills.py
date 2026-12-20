"""Bill extraction: DESCO, DPDC, REB (electricity) and Titas (gas) bills.

1. Result cache: the SHA-256 of the file is stored in bills.file_hash. The same
   file uploaded again for the factory reuses the earlier extraction without a
   model call, and is held for review as a possible duplicate.
2. OCR: text layer of a PDF (pypdf), or Tesseract for photos when installed.
3. The fast model, Gemini Flash-Lite or Claude Haiku (prompts/bill_extraction.md, three few-shot examples, JSON schema)
   reads the bill and the OCR text. Pydantic validates the reply; one retry.
   Bills uploaded with defer=true wait for the monthly Message Batches job
   (app/ai/batch.py) at half the price.
4. Python checks the result: plausibility (unit, period, quantity) and, for
   electricity, that the energy charge (units x the factory's BERC rate) plus the
   demand charge (by the class's demand basis) is within 15% of the billed amount
   before VAT and other fees, i.e. the printed energy and demand charge lines. No
   VAT rate is assumed anywhere. Any failed check, or confidence under
   BILL_AUTO_APPROVE (0.9), sends the bill to human review; otherwise it is
   approved and spread into emissions.

Without the LLM provider's key, or once the factory's monthly AI budget is spent, a
regex extractor runs instead; its confidence is capped at 0.5, so its results
always go to a human.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import logging
import os
import re
from datetime import date

from pydantic import BaseModel, Field

from ..ai import client as ai
from ..ai import prompts
from ..ai.schemas import BillExtraction
from ..config import get_settings
from ..optimize import tariff as tariffs

log = logging.getLogger("greenthread.bills")

PROVIDERS = {"DESCO": "grid_electricity", "DPDC": "grid_electricity", "REB": "grid_electricity", "PBS": "grid_electricity",
             "PALLI BIDYUT": "grid_electricity", "BPDB": "grid_electricity", "NESCO": "grid_electricity",
             "WZPDCL": "grid_electricity", "TITAS": "natural_gas", "BAKHRABAD": "natural_gas", "KARNAPHULI": "natural_gas",
             "JALALABAD": "natural_gas"}
SOURCE_UNIT = {"grid_electricity": "kWh", "natural_gas": "m3", "diesel": "L", "lpg": "L"}
UNIT_SOURCE = {"kWh": "grid_electricity", "m3": "natural_gas"}
# plausible BDT per unit ranges for sources without a factory tariff (generous bounds)
TARIFF_RANGE = {"natural_gas": (8.0, 80.0)}


class BillFields(BaseModel):
    """The fields stored on the bill row (the model's reply, mapped by Python)."""
    provider: str | None = Field(default=None, description="Utility name, e.g. DESCO, DPDC, REB, Titas")
    period_start: str | None = Field(default=None, description="Billing period start, YYYY-MM-DD")
    period_end: str | None = Field(default=None, description="Billing period end, YYYY-MM-DD")
    energy_source: str | None = Field(default=None, description="grid_electricity, natural_gas, diesel, lpg")
    quantity: float | None = Field(default=None, description="Energy consumed in the period")
    unit: str | None = Field(default=None, description="kWh for electricity, m3 for gas")
    cost_bdt: float | None = Field(default=None, description="Total amount payable in Taka")
    confidence: float = 0.0
    account_no_last4: str | None = None
    energy_charge_bdt: float | None = None       # printed charge lines, before VAT and fees
    demand_charge_bdt: float | None = None
    peak_units: float | None = None
    offpeak_units: float | None = None
    max_demand_kw: float | None = None
    notes: str | None = None


def source_of(utility: str | None, unit: str | None) -> str | None:
    """The energy source is decided in Python from the utility name (or the unit)."""
    up = (utility or "").upper()
    for name, src in PROVIDERS.items():
        if name in up:
            return src
    return UNIT_SOURCE.get(unit or "")


def from_extraction(x: BillExtraction) -> BillFields:
    return BillFields(provider=x.utility, period_start=x.period_start.isoformat() if x.period_start else None,
                      period_end=x.period_end.isoformat() if x.period_end else None,
                      energy_source=source_of(x.utility, x.unit), quantity=x.units, unit=x.unit, cost_bdt=x.amount_bdt,
                      confidence=x.confidence, account_no_last4=x.account_no_last4,
                      energy_charge_bdt=x.energy_charge_bdt, demand_charge_bdt=x.demand_charge_bdt,
                      peak_units=x.peak_units, offpeak_units=x.offpeak_units, max_demand_kw=x.max_demand_kw)


def file_hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def ocr_text(data: bytes, content_type: str) -> str:
    """Best-effort text: PDF text layer, else Tesseract if installed."""
    if content_type == "application/pdf" or data[:4] == b"%PDF":
        try:
            from pypdf import PdfReader

            text = "\n".join((p.extract_text() or "") for p in PdfReader(io.BytesIO(data)).pages[:5])
            if text.strip():
                return text
        except Exception:  # noqa: BLE001
            log.warning("pdf text extraction failed", exc_info=True)
        return ""
    try:
        import pytesseract
        from PIL import Image

        return pytesseract.image_to_string(Image.open(io.BytesIO(data)), lang="eng+ben")
    except Exception:  # noqa: BLE001
        return ""


def _bangla_digits(s: str) -> str:
    return s.translate(str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789"))


def regex_extract(text: str) -> BillFields:
    t = _bangla_digits(text)
    up = t.upper()
    provider = next((p for p in PROVIDERS if p in up), None)
    source = PROVIDERS.get(provider) if provider else None
    qty = unit = None
    m = re.search(r"(?:TOTAL\s+)?(?:CONSUMPTION|(?:UNITS?|GAS|ENERGY)\s+CONSUMED|USAGE)[^\d]{0,30}?"
                  r"(?:\((KWH|M3|M³)\)[^\d]{0,10})?([\d,]+(?:\.\d+)?)\s*(KWH|M3|M³|CUBIC)?", up)
    if m:
        qty = float(m.group(2).replace(",", ""))
        unit = {"KWH": "kWh", "M3": "m3", "M³": "m3", "CUBIC": "m3"}.get(m.group(3) or m.group(1) or "", None)
    else:
        # meter readings only (e.g. REB): present - previous, times the multiplying factor
        prev = re.search(r"PREVIOUS\s+READING[^\d]{0,10}([\d,]+(?:\.\d+)?)", up)
        pres = re.search(r"PRESENT\s+READING[^\d]{0,10}([\d,]+(?:\.\d+)?)", up)
        mf = re.search(r"M\.?\s*F\.?[^\d]{0,5}([\d.]+)", up)
        if prev and pres:
            diff = float(pres.group(1).replace(",", "")) - float(prev.group(1).replace(",", ""))
            if diff > 0:
                qty = diff * (float(mf.group(1)) if mf else 1.0)
    if unit is None and source:
        unit = SOURCE_UNIT[source]
    cost = None
    m = re.search(r"(?:TOTAL\s+(?:AMOUNT|PAYABLE|BILL)|NET\s+PAYABLE|AMOUNT\s+PAYABLE|BILL\s+AMOUNT)[^\d]{0,30}([\d,]+(?:\.\d+)?)", up)
    if m:
        cost = float(m.group(1).replace(",", ""))
    def dates_in(s: str) -> list[date]:
        out = []
        for d in re.findall(r"(\d{4})-(\d{2})-(\d{2})|(\d{2})[/.-](\d{2})[/.-](\d{4})", s):
            try:
                out.append(date(int(d[0]), int(d[1]), int(d[2])) if d[0] else date(int(d[5]), int(d[4]), int(d[3])))
            except ValueError:
                pass
        return out

    # the billing period: a line with two dates ("01-10-2026 to 31-10-2026", previous and
    # present reading dates); else every date except the payment due date's line
    pairs = [sorted(ds) for ds in (dates_in(ln) for ln in t.splitlines()) if len(ds) >= 2]
    if pairs:
        parsed = pairs[0]
    else:
        parsed = sorted(d for ln in t.splitlines()
                        if not re.search(r"LAST\s+DATE|DUE\s+DATE|PAY\s+BY|পরিশোধের", ln, re.I) for d in dates_in(ln))
    return BillFields(provider=provider, energy_source=source, quantity=qty, unit=unit, cost_bdt=cost,
                      period_start=parsed[0].isoformat() if len(parsed) >= 2 else None,
                      period_end=parsed[-1].isoformat() if len(parsed) >= 2 else None,
                      confidence=0.5 if (qty and source) else 0.2, notes="regex fallback")


# ---------------------------------------------------------------------------
# The model call
# ---------------------------------------------------------------------------
def request(data: bytes, content_type: str, ocr: str) -> ai.Request:
    """The bill_extraction request: cached system prompt + examples, then the bill."""
    b64 = base64.standard_b64encode(data).decode()
    if content_type == "application/pdf" or data[:4] == b"%PDF":
        block = {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": b64}}
    elif content_type in ("image/jpeg", "image/png", "image/webp", "image/gif"):
        block = {"type": "image", "source": {"type": "base64", "media_type": content_type, "data": b64}}
    else:
        block = None
    text = "Extract the fields from this bill.\n\nOCR text (may contain errors):\n" + (ocr[:20000] or "(none)")
    content = ([block] if block else []) + [{"type": "text", "text": text}]
    return ai.Request(task="bill_extraction", system=ai.system_blocks(prompts.text("bill_extraction"), prompts.bill_examples()),
                      content=content, schema=BillExtraction, max_tokens=2048, effort="low")


def llm_extract(conn, factory_id: str, data: bytes, content_type: str, ocr: str, ref: str | None = None) -> BillFields | None:
    """The fast model (BILL_MODEL) reads the bill, as a PDF or image plus OCR text. None (regex fallback) when the model is not
    configured, the budget is spent, or the reply fails validation twice.
    BILL_LLM=off forces the regex extractor."""
    if os.environ.get("BILL_LLM", "on").lower() in ("off", "0", "false"):
        return None
    try:
        out = ai.structured_call(conn, request(data, content_type, ocr), factory_id=factory_id, ref=ref)
    except ai.AIError as e:
        log.warning("bill extraction unavailable (%s): %s", e.code, e)
        return None
    return from_extraction(out)


# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------
def plausibility(f: BillFields) -> tuple[float, list[str]]:
    """Multiply the model confidence down for each failed check."""
    issues: list[str] = []
    factor = 1.0
    required = [f.period_start, f.period_end, f.energy_source, f.quantity, f.unit]
    if any(v in (None, "") for v in required):
        issues.append("missing_fields")
        factor *= 0.5
    if f.energy_source and f.energy_source not in SOURCE_UNIT:
        issues.append("unknown_energy_source")
        factor *= 0.5
    if f.energy_source in SOURCE_UNIT and f.unit and f.unit != SOURCE_UNIT[f.energy_source]:
        issues.append("unit_does_not_match_source")
        factor *= 0.6
    try:
        if f.period_start and f.period_end:
            ps, pe = date.fromisoformat(f.period_start), date.fromisoformat(f.period_end)
            days = (pe - ps).days + 1
            if days <= 0 or days > 62:
                issues.append("implausible_period")
                factor *= 0.5
    except ValueError:
        issues.append("bad_date")
        factor *= 0.5
    if f.quantity is not None and f.quantity <= 0:
        issues.append("non_positive_quantity")
        factor *= 0.5
    if f.quantity and f.cost_bdt and f.energy_source in TARIFF_RANGE:
        lo, hi = TARIFF_RANGE[f.energy_source]
        rate = f.cost_bdt / f.quantity
        if not lo <= rate <= hi:
            issues.append(f"unusual_tariff_{rate:.1f}_bdt_per_unit")
            factor *= 0.7
    return max(0.0, min(1.0, f.confidence * factor)), issues


def tariff_check(conn, factory_id: str, f: BillFields) -> dict | None:
    """Electricity: energy charge + demand charge, priced by the factory's BERC
    tariff, must be within 15% of the billed amount before VAT and other fees.

    Billed before VAT   the printed energy charge + demand charge lines (no VAT rate
                        is assumed; without those lines the bill goes to review)
    Energy charge       flat mode: units x flat rate; time-of-use: peak units x peak
                        rate + off-peak units x off-peak rate when the bill splits them,
                        else a range from all units off-peak to all units at peak
    Demand charge       one bill month: sanctioned load x rate (LT/MT), or
                        max(recorded maximum demand, 0.8 x sanctioned load) x rate (HT/EHT)
    """
    if f.energy_source != "grid_electricity" or not f.quantity:
        return None
    on = date.fromisoformat(f.period_end) if f.period_end else date.today()
    t = tariffs.for_factory(conn, factory_id, on)
    if t is None:
        return {"ok": False, "issue": "no_tariff_to_check", "detail": "no tariff or tariff class is set for this factory"}
    base = {"tariff": t.name, "tariff_class": t.class_code, "rate_mode": t.rate_mode, "demand_basis": t.demand_basis,
            "source": t.source}
    if f.energy_charge_bdt is None and f.demand_charge_bdt is None:
        return {**base, "ok": False, "issue": "no_pre_vat_amount_to_check",
                "detail": "the bill shows no energy or demand charge line before VAT"}
    billed = (f.energy_charge_bdt or 0.0) + (f.demand_charge_bdt or 0.0)
    e_lo, e_hi = t.energy_charge(f.quantity, f.peak_units, f.offpeak_units)
    demand = 0.0
    if t.demand_charge_bdt_per_kw:
        if t.sanctioned_load_kw is None:
            return {**base, "ok": False, "issue": "no_sanctioned_load_to_check",
                    "detail": "the factory's sanctioned load is not set, so the demand charge cannot be priced"}
        if t.demand_basis == tariffs.RECORDED_80 and f.max_demand_kw is None:
            return {**base, "ok": False, "issue": "no_recorded_demand_to_check",
                    "detail": "the bill shows no recorded maximum demand"}
        demand = float(t.demand_charge_month(f.max_demand_kw))
    tol = get_settings().bill_tariff_tolerance
    lo, hi = e_lo + demand, e_hi + demand
    ok = lo * (1 - tol) <= billed <= hi * (1 + tol)
    return {**base, "ok": ok, "issue": None if ok else "amount_does_not_match_tariff",
            "expected_bdt": [round(lo, 2), round(hi, 2)], "energy_charge_bdt": [round(e_lo, 2), round(e_hi, 2)],
            "demand_charge_bdt": round(demand, 2), "billed_before_vat_bdt": round(billed, 2), "tolerance": tol}


def checks(conn, factory_id: str, f: BillFields) -> tuple[float, list[str], dict | None]:
    confidence, issues = plausibility(f)
    tc = tariff_check(conn, factory_id, f)
    if tc and not tc["ok"]:
        issues.append(tc["issue"])
    return confidence, issues, tc


# ---------------------------------------------------------------------------
# Applying to a bill row
# ---------------------------------------------------------------------------
def _cached(conn, factory_id: str, digest: str, bill_id: str) -> dict | None:
    row = conn.execute(
        """select id::text as id, extracted from public.bills
            where factory_id = %s and file_hash = %s and id <> %s and extraction_status = 'done'
              and extracted ->> 'method' in ('llm', 'llm_batch')
            order by created_at limit 1""", (factory_id, digest, bill_id)).fetchone()
    return row


def save(conn, bill_id: str, factory_id: str, fields: BillFields, method: str, *, ocr_chars: int = 0,
         extra_issues: list[str] | None = None, extra: dict | None = None, review: bool = False) -> dict:
    """Run the checks, store the result and decide approve or review (review=True:
    always a draft for a person to check, e.g. bills sent through the MCP server)."""
    confidence, issues, tc = checks(conn, factory_id, fields)
    if method == "regex":
        confidence = min(confidence, 0.5)
    issues = issues + list(extra_issues or [])
    out = {"fields": fields.model_dump(), "confidence": round(confidence, 3), "issues": issues, "method": method,
           "ocr_chars": ocr_chars, "tariff_check": tc, **(extra or {})}
    auto = out["confidence"] >= get_settings().bill_auto_approve and not issues and not review
    f = out["fields"]
    row = conn.execute(
        """update public.bills set provider = coalesce(%s, provider), period_start = %s, period_end = %s,
                  energy_source = %s::public.energy_source, quantity = %s, unit = %s, cost_bdt = %s,
                  extraction_confidence = %s, extracted = %s::jsonb, extraction_status = 'done',
                  status = case when %s then 'approved'::public.bill_status else 'pending_review'::public.bill_status end
            where id = %s returning id::text, status::text""",
        (f["provider"], f["period_start"], f["period_end"],
         f["energy_source"] if f["energy_source"] in SOURCE_UNIT else None,
         f["quantity"], f["unit"], f["cost_bdt"], out["confidence"], json.dumps(out, default=str), auto, bill_id)).fetchone()
    if row is None:
        raise LookupError("bill not found")
    out["status"] = row["status"] if isinstance(row, dict) else row[1]
    out["needs_review"] = out["status"] != "approved"
    return out


def apply_to_bill(conn, bill_id: str, data: bytes, content_type: str, *, defer: bool = False, review: bool = False) -> dict:
    """Extract a stored bill now, from the result cache, or (defer) queue it for the
    monthly batch."""
    b = conn.execute("select factory_id::text as factory_id from public.bills where id = %s", (bill_id,)).fetchone()
    if b is None:
        raise LookupError("bill not found")
    factory_id = b["factory_id"]
    digest = file_hash(data)
    conn.execute("update public.bills set file_hash = %s where id = %s", (digest, bill_id))

    hit = _cached(conn, factory_id, digest, bill_id)
    if hit:
        # same file as an earlier bill: no model call; hold for review so it is not counted twice
        prev = hit["extracted"]
        ai.log_usage(conn, task="bill_extraction", model=prev.get("model") or "cache", outcome="cache_hit",
                     factory_id=factory_id, cached_result=True, ref=bill_id)
        fields = BillFields(**prev["fields"])
        return save(conn, bill_id, factory_id, fields, "cache", ocr_chars=prev.get("ocr_chars", 0),
                    extra_issues=[f"duplicate_of_bill_{hit['id']}"], extra={"cached_from": hit["id"]}, review=review)

    if defer:
        conn.execute("update public.bills set extraction_status = 'queued' where id = %s", (bill_id,))
        return {"status": "pending_review", "needs_review": True, "method": "queued", "extraction_status": "queued",
                "issues": [], "confidence": None, "fields": None}

    ocr = ocr_text(data, content_type)
    fields = llm_extract(conn, factory_id, data, content_type, ocr, ref=bill_id)
    method = "llm"
    if fields is None:
        fields = regex_extract(ocr)
        method = "regex"
    return save(conn, bill_id, factory_id, fields, method, ocr_chars=len(ocr),
                extra={"model": ai.model_for("bill_extraction")} if method == "llm" else None, review=review)


def extract(data: bytes, content_type: str) -> dict:
    """Offline extraction without a bill row (regex only): used by tooling and tests."""
    ocr = ocr_text(data, content_type)
    fields = regex_extract(ocr)
    confidence, issues = plausibility(fields)
    return {"fields": fields.model_dump(), "confidence": round(min(confidence, 0.5), 3), "issues": issues,
            "method": "regex", "ocr_chars": len(ocr)}
