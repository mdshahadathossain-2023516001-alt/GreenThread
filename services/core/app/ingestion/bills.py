"""Bill extraction: DESCO, DPDC, REB (electricity) and Titas (gas) bills.

1. OCR: text layer of a PDF (pypdf), or Tesseract for photos when installed.
2. A language model (Claude) reads the bill itself plus the OCR text and
   returns structured fields with a self-reported confidence.
3. Plausibility checks lower the confidence (wrong unit for the source, odd
   tariff, impossible period). Under BILL_AUTO_APPROVE (0.9) the bill waits for
   a human check; at or above it the bill is approved and spread into emissions.

Without Anthropic credentials a regex extractor runs instead; its confidence is
capped at 0.5, so its results always go to a human.
"""
from __future__ import annotations

import base64
import io
import logging
import os
import re
from datetime import date

from pydantic import BaseModel, Field

from ..config import get_settings

log = logging.getLogger("greenthread.bills")

PROVIDERS = {"DESCO": "grid_electricity", "DPDC": "grid_electricity", "REB": "grid_electricity",
             "BPDB": "grid_electricity", "NESCO": "grid_electricity", "WZPDCL": "grid_electricity",
             "TITAS": "natural_gas", "BAKHRABAD": "natural_gas", "KARNAPHULI": "natural_gas"}
SOURCE_UNIT = {"grid_electricity": "kWh", "natural_gas": "m3", "diesel": "L", "lpg": "L"}
# plausible BDT per unit ranges (2024-2026 tariffs, generous bounds)
TARIFF_RANGE = {"grid_electricity": (4.0, 25.0), "natural_gas": (8.0, 80.0)}


class BillFields(BaseModel):
    provider: str | None = Field(description="Utility name, e.g. DESCO, DPDC, REB, Titas")
    period_start: str | None = Field(description="Billing period start, YYYY-MM-DD")
    period_end: str | None = Field(description="Billing period end, YYYY-MM-DD")
    energy_source: str | None = Field(description="One of: grid_electricity, natural_gas, diesel, lpg")
    quantity: float | None = Field(description="Energy consumed in the period (not a meter register reading)")
    unit: str | None = Field(description="Unit of quantity: kWh for electricity, m3 for gas")
    cost_bdt: float | None = Field(description="Total amount payable in Bangladeshi Taka")
    confidence: float = Field(description="Your confidence from 0 to 1 that every field above is correct")
    notes: str | None = Field(default=None, description="Anything unclear, e.g. unreadable digits")


PROMPT = """You are reading a utility bill from a garment factory in Bangladesh (DESCO, DPDC, REB/PBS, \
BPDB, NESCO or WZPDCL for electricity; Titas or another gas distributor for natural gas). Bills may mix \
Bangla and English and use Bangla digits (০-৯).

Extract the billing period, the energy consumed in that period, its unit, and the total amount payable in Taka.
- quantity is consumption for the period. If the bill shows previous and present meter readings and a \
multiplying factor, consumption = (present - previous) x factor; use the printed consumption when present.
- For electricity with peak/off-peak split, report the total kWh.
- Dates as YYYY-MM-DD. Leave a field null if it is not on the bill rather than guessing.
- confidence: your honest probability that all extracted fields are correct.

OCR text (may contain errors):
{ocr}
"""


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
    m = re.search(r"(?:TOTAL\s+)?(?:CONSUMPTION|UNITS?\s+CONSUMED|USAGE)[^\d]{0,30}([\d,]+(?:\.\d+)?)\s*(KWH|M3|M³|CUBIC)?", up)
    if m:
        qty = float(m.group(1).replace(",", ""))
        unit = {"KWH": "kWh", "M3": "m3", "M³": "m3", "CUBIC": "m3"}.get(m.group(2) or "", None)
    if unit is None and source:
        unit = SOURCE_UNIT[source]
    cost = None
    m = re.search(r"(?:TOTAL\s+(?:AMOUNT|PAYABLE|BILL)|NET\s+PAYABLE|AMOUNT\s+PAYABLE)[^\d]{0,30}([\d,]+(?:\.\d+)?)", up)
    if m:
        cost = float(m.group(1).replace(",", ""))
    dates = re.findall(r"(\d{4})-(\d{2})-(\d{2})|(\d{2})[/.-](\d{2})[/.-](\d{4})", t)
    parsed = []
    for d in dates:
        try:
            parsed.append(date(int(d[0]), int(d[1]), int(d[2])) if d[0] else date(int(d[5]), int(d[4]), int(d[3])))
        except ValueError:
            pass
    parsed.sort()
    return BillFields(provider=provider, energy_source=source, quantity=qty, unit=unit, cost_bdt=cost,
                      period_start=parsed[0].isoformat() if len(parsed) >= 2 else None,
                      period_end=parsed[-1].isoformat() if len(parsed) >= 2 else None,
                      confidence=0.5 if (qty and source) else 0.2, notes="regex fallback")


def llm_extract(data: bytes, content_type: str, ocr: str) -> BillFields | None:
    """Claude reads the bill. Returns None when credentials are not configured."""
    if os.environ.get("BILL_LLM", "on").lower() in ("off", "0", "false"):
        return None
    try:
        import anthropic
    except ImportError:
        return None
    try:
        client = anthropic.Anthropic()
    except Exception:  # noqa: BLE001 - no credentials configured
        return None

    b64 = base64.standard_b64encode(data).decode()
    if content_type == "application/pdf" or data[:4] == b"%PDF":
        block = {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": b64}}
    elif content_type in ("image/jpeg", "image/png", "image/webp", "image/gif"):
        block = {"type": "image", "source": {"type": "base64", "media_type": content_type, "data": b64}}
    else:
        block = None
    content = ([block] if block else []) + [{"type": "text", "text": PROMPT.format(ocr=ocr[:20000] or "(none)")}]

    try:
        resp = client.beta.messages.parse(
            model=get_settings().bill_model,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "medium"},
            messages=[{"role": "user", "content": content}],
            output_format=BillFields,
        )
    except anthropic.AuthenticationError:
        log.warning("Anthropic credentials rejected; using regex extractor")
        return None
    except anthropic.BadRequestError as e:
        log.warning("bill extraction request rejected: %s", e.message)
        return None
    except anthropic.RateLimitError:
        log.warning("rate limited after retries; using regex extractor")
        return None
    except anthropic.APIStatusError as e:
        log.warning("Anthropic API error %s: %s", e.status_code, e.message)
        return None
    except anthropic.APIConnectionError:
        log.warning("could not reach the Anthropic API; using regex extractor")
        return None
    except anthropic.AnthropicError as e:  # e.g. no credentials could be resolved
        log.warning("bill extraction unavailable (%s); using regex extractor", e)
        return None

    if resp.stop_reason == "refusal" or resp.parsed_output is None:
        log.warning("bill extraction returned no structured output (stop_reason=%s)", resp.stop_reason)
        return None
    return resp.parsed_output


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


def extract(data: bytes, content_type: str) -> dict:
    ocr = ocr_text(data, content_type)
    fields = llm_extract(data, content_type, ocr)
    method = "llm"
    if fields is None:
        fields = regex_extract(ocr)
        method = "regex"
        fields.confidence = min(fields.confidence, 0.5)
    confidence, issues = plausibility(fields)
    return {"fields": fields.model_dump(), "confidence": round(confidence, 3), "issues": issues,
            "method": method, "ocr_chars": len(ocr)}


def apply_to_bill(conn, bill_id: str, data: bytes, content_type: str) -> dict:
    """Run extraction for a stored bill and update its row."""
    import json

    out = extract(data, content_type)
    f = out["fields"]
    auto = out["confidence"] >= get_settings().bill_auto_approve and not out["issues"]
    row = conn.execute(
        """update public.bills set provider = coalesce(%s, provider), period_start = %s, period_end = %s,
                  energy_source = %s::public.energy_source, quantity = %s, unit = %s, cost_bdt = %s,
                  extraction_confidence = %s, extracted = %s::jsonb,
                  status = case when %s then 'approved'::public.bill_status else 'pending_review'::public.bill_status end
            where id = %s returning id::text, status::text""",
        (f["provider"], f["period_start"], f["period_end"],
         f["energy_source"] if f["energy_source"] in SOURCE_UNIT else None,
         f["quantity"], f["unit"], f["cost_bdt"], out["confidence"], json.dumps(out), auto, bill_id)).fetchone()
    if row is None:
        raise LookupError("bill not found")
    out["status"] = row["status"] if isinstance(row, dict) else row[1]
    out["needs_review"] = out["status"] != "approved"
    return out
