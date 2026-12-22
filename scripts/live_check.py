#!/usr/bin/env python3
"""Live AI check against a running stack (core service with a real GEMINI_API_KEY,
knowledge base loaded with load_kb.py --rechunk --reference plus the PEFCR and ESPR):

    WEB_URL=http://localhost:3000 SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... \
      services/core/.venv/bin/python scripts/live_check.py

As the factory admin (DEMO_PASSWORD or DEMO_PASSWORD_ADMIN), through the web app:
  1. four standards questions (PEF, ESPR, GHG Protocol Scope 2, and one the documents
     cannot answer, which must come back "not found"): answer, outcome and citations
  2. the three example bills (DESCO, Titas, REB) as PDFs: extracted fields, method
     (llm / regex) and whether they wait for review
  3. this month's ai_usage: calls, tokens and cost by task
Prints no key or secret. Each run adds three bills (pending review) to the demo factory.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))
from demo_path import ANON, FACTORY, StepFailed, api, bill_pdf, check, sign_in  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
QUESTIONS = [
    ("PEF", "Under the PEF Category Rules for apparel and footwear, how is the energy of the dyeing and finishing stage allocated?"),
    ("ESPR", "Under the Ecodesign for Sustainable Products Regulation, what information must a digital product passport contain?"),
    ("GHG Scope 2", "What is the difference between the location-based and the market-based method for Scope 2 emissions?"),
    ("not in the documents", "What is the minimum wage for garment workers in Bangladesh in 2026?"),
]


def ask(client: httpx.Client, question: str) -> dict:
    """POST the question and read the server-sent events to the final 'done' event."""
    done: dict = {}
    with client.stream("POST", f"/factories/{FACTORY}/assistant/ask", json={"question": question}, timeout=180) as r:
        if r.status_code != 200:
            raise StepFailed(f"ask: HTTP {r.status_code} {r.read().decode()[:500]}")
        event = None
        for line in r.iter_lines():
            if line.startswith("event:"):
                event = line.split(":", 1)[1].strip()
            elif line.startswith("data:") and event == "done":
                done = json.loads(line.split(":", 1)[1])
    return done


def main() -> int:
    if not ANON:
        print("set SUPABASE_ANON_KEY (and WEB_URL / SUPABASE_URL if not the local defaults)", file=sys.stderr)
        return 2
    admin = api(sign_in("admin"))

    failures = 0
    print("== Standards questions")
    for label, q in QUESTIONS:
        try:
            d = ask(admin, q)
        except StepFailed as e:
            failures += 1
            print(f"\n[{label}] {q}\n  FAILED: {e}")
            continue
        print(f"\n[{label}] {q}\n  outcome: {d.get('outcome')}\n  answer: {(d.get('text') or '').strip()[:900]}")
        if label == "not in the documents" and not d.get("not_found"):
            failures += 1
            print("  FAILED: a question the documents cannot answer must come back 'not found'")
        for c in d.get("citations") or []:
            print(f"  cite {c.get('label', '')}: {c.get('title')} | {c.get('section_path') or ''} | {c.get('source') or ''} {c.get('year') or ''}")

    print("\n== Example bills")
    for name in ("desco", "titas", "reb"):
        text = (ROOT / f"services/core/prompts/examples/{name}.txt").read_text(encoding="utf-8")
        # the PDF font has no Bangla glyphs: Bangla digits become ASCII, other Bangla text is left out
        ascii_lines = ["".join(ch for ch in ln.translate(BN_DIGITS) if ch.isascii()).strip(" /") for ln in text.splitlines()]
        pdf = bill_pdf([ln for ln in ascii_lines if ln])
        out = check(admin.post(f"/factories/{FACTORY}/bills", files={"file": (f"{name}.pdf", pdf, "application/pdf")}),
                    f"upload {name}")["data"]
        f = out.get("fields") or {}
        print(f"  {name}: method={out.get('method')} status={out.get('status')} confidence={out.get('confidence')} "
              f"provider={f.get('provider')} {f.get('quantity')} {f.get('unit')} {f.get('period_start')}..{f.get('period_end')} "
              f"Tk {f.get('cost_bdt')} issues={out.get('issues')}")

    print("\n== ai_usage this month")
    u = check(admin.get(f"/factories/{FACTORY}/ai-usage"), "ai usage")["data"]
    for t in u["tasks"]:
        print(f"  {t['task']}: {t['calls']} calls, {t['input_tokens']} input tokens, {t['cache_read_tokens']} cached, "
              f"USD {t['cost_usd']:.6f}")
    print(f"  total this month: USD {u['spent_usd']:.6f} (limit {u['limit_usd'] or 'platform default'})")
    if failures:
        print(f"\n{failures} check(s) failed")
    return 1 if failures else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except StepFailed as e:
        print(f"FAIL  {e}", file=sys.stderr)
        sys.exit(1)
