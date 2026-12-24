#!/usr/bin/env python3
"""Run the README demo path end to end against a running stack, as the real roles:

    WEB_URL=http://localhost:3000 SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... \
      services/core/.venv/bin/python scripts/demo_path.py

Needs the core service, the web app, Supabase (auth, REST, storage, the sign_passport
function) and the seed's demo users. Every step goes through the web app's /api/v1
routes (the ones the screens call) with that user's own access token, so RLS and the
role checks apply:

  energy manager   upload a bill, review and approve it, read the emissions
                   dashboard, build and accept tomorrow's schedule
  merchandiser     create an order for the demo buyer, allocate it to lines,
                   submit the draft passport for review
  compliance       see the plausibility flags, clear them with a note, approve
  factory admin    publish (sign) the approved passport and share it with the buyer
  buyer            see the shared passport
  anyone           open the public page and check it verifies

Passwords: DEMO_PASSWORD (default: the local seed's greenthread-demo), or one per
role with DEMO_PASSWORD_ENERGY / _MERCH / _COMPLIANCE / _ADMIN / _BUYER. Prints one
line per step; exits 1 at the first failure with the response that caused it.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import uuid

import httpx

FACTORY = "f0000000-0000-4000-8000-000000000001"
BUYER_ORG = "b0000000-0000-4000-8000-000000000001"
USERS = {"energy": "energy@demo.greenthread.test", "merch": "merch@demo.greenthread.test",
         "compliance": "compliance@demo.greenthread.test", "admin": "admin@demo.greenthread.test",
         "buyer": "buyer@demo.greenthread.test"}

WEB = os.environ.get("WEB_URL", "http://localhost:3000").rstrip("/")
SB = os.environ.get("SUPABASE_URL", "http://127.0.0.1:54321").rstrip("/")
ANON = os.environ.get("SUPABASE_ANON_KEY", "")


class StepFailed(RuntimeError):
    pass


def step(name: str, detail: str = "") -> None:
    print(f"ok    {name}" + (f": {detail}" if detail else ""), flush=True)


def check(resp: httpx.Response, name: str, expect: tuple[int, ...] = (200, 201)) -> dict:
    if resp.status_code not in expect:
        raise StepFailed(f"{name}: HTTP {resp.status_code} {resp.text[:800]}")
    try:
        return resp.json()
    except ValueError:
        return {}


def sign_in(role: str) -> str:
    pw = os.environ.get(f"DEMO_PASSWORD_{role.upper()}") or os.environ.get("DEMO_PASSWORD", "greenthread-demo")
    r = httpx.post(f"{SB}/auth/v1/token?grant_type=password", headers={"apikey": ANON},
                   json={"email": USERS[role], "password": pw}, timeout=30)
    return check(r, f"sign in as {role}")["access_token"]


def api(token: str):
    return httpx.Client(base_url=f"{WEB}/api/v1", headers={"authorization": f"Bearer {token}"}, timeout=120)


def bill_pdf(lines: list[str]) -> bytes:
    """A one-page PDF with a text layer (what a scanned-and-OCRed or e-bill looks like)."""
    text = "BT /F1 11 Tf 50 780 Td 14 TL " + " ".join(
        "(" + ln.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") + ") '" for ln in lines) + " ET"
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
            f"<< /Length {len(text)} >>\nstream\n{text}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def main() -> int:
    if not ANON:
        print("set SUPABASE_ANON_KEY (and WEB_URL / SUPABASE_URL if not the local defaults)", file=sys.stderr)
        return 2
    run = uuid.uuid4().hex[:6]
    today = dt.date.today()

    # ---------------------------------------------------------------- energy manager
    energy = api(sign_in("energy"))
    step("energy manager signed in")
    # a gas bill for a month no approved gas bill covers yet
    month = dt.date(2020 + int(run, 16) % 6, int(run[:2], 16) % 12 + 1, 1)
    end = (month.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1)
    pdf = bill_pdf(["TITAS GAS TRANSMISSION & DISTRIBUTION PLC", "Customer: Demo Knit Composite Ltd   Account: ****0937",
                    f"Billing period: {month:%d/%m/%Y} - {end:%d/%m/%Y}",
                    "Gas consumed: 3,100 m3   Rate: Tk 30.00/m3", "Gas bill amount: Tk 93,000.00"])
    r = energy.post(f"/factories/{FACTORY}/bills", files={"file": (f"titas-{run}.pdf", pdf, "application/pdf")})
    up = check(r, "upload a bill")["data"]
    bill_id = up.get("bill_id") or up.get("id")
    step("bill uploaded and read", f"method={up.get('method')} status={up.get('status')} quantity={up.get('fields', {}).get('quantity')}"
         f" {up.get('fields', {}).get('unit')} period={up.get('fields', {}).get('period_start')}..{up.get('fields', {}).get('period_end')}")
    if up.get("status") != "approved":
        r = energy.patch(f"/bills/{bill_id}", json={"status": "approved", "provider": "Titas Gas", "energy_source": "natural_gas",
                                                    "quantity": 3100, "unit": "m3", "cost_bdt": 93000,
                                                    "period_start": month.isoformat(), "period_end": end.isoformat()})
        b = check(r, "approve the bill")["data"]
        step("bill reviewed and approved by the energy manager", f"status={b['status']}")

    frm, to = (today - dt.timedelta(days=30)).isoformat(), (today + dt.timedelta(days=1)).isoformat()
    em = check(energy.get(f"/factories/{FACTORY}/emissions", params={"from": frm, "to": to, "group": "day"}), "emissions dashboard")
    rows = em.get("data") or []
    kg = sum(float(x.get("kg_co2e") or 0) for x in rows)
    if not rows or kg <= 0:
        raise StepFailed(f"emissions dashboard: no emissions in the last 30 days ({json.dumps(em)[:400]})")
    step("emissions dashboard", f"{len(rows)} days, {kg / 1000:.1f} t CO2e in the last 30 days")

    # no date: the server plans "tomorrow" in the factory's own time zone, as the screen does
    plan = check(energy.post(f"/factories/{FACTORY}/schedules", json={}), "build tomorrow's schedule")["data"]
    sid = plan.get("schedule_id") or plan.get("id")
    if not sid:
        raise StepFailed(f"build tomorrow's schedule: no schedule id in {json.dumps(plan)[:400]}")
    step("schedule built", f"peak {plan.get('before', {}).get('peak_kw')} -> {plan.get('after', {}).get('peak_kw')} kW, "
                           f"saving {plan.get('saving_bdt')} BDT")
    r = energy.patch(f"/schedules/{sid}", json={"status": "accepted"})
    if r.status_code == 409 and r.json().get("error", {}).get("code") == "day_already_planned":
        step("schedule: a plan for this day was already accepted (earlier run)", r.json()["error"]["message"])
    else:
        acc = check(r, "accept the schedule")["data"]
        step("schedule accepted by the energy manager", f"status={acc['status']}")

    # ---------------------------------------------------------------- merchandiser
    merch = api(sign_in("merch"))
    step("merchandiser signed in")
    start, finish = today - dt.timedelta(days=14), today - dt.timedelta(days=8)
    order = check(merch.post(f"/factories/{FACTORY}/orders", json={
        "po_number": f"PO-DEMO-{run}", "product": "Crew-neck T-shirt, 180 gsm", "pieces": 12000,
        "start_date": start.isoformat(), "end_date": finish.isoformat(), "buyer_org_id": BUYER_ORG}), "create an order")["data"]
    step("order created", f"{order['po_number']}, {order['pieces']} pieces")
    lines = check(merch.get(f"/factories/{FACTORY}/lines"), "list lines")["data"]
    sewing = [ln for ln in lines if ln.get("type") in ("sewing", "knitting", "cutting", "finishing")][:2] or lines[:2]
    allocs = [{"line_id": ln["id"], "period_start": f"{start}T00:00:00+06:00", "period_end": f"{finish}T23:59:00+06:00",
               "machine_hours": 60} for ln in sewing]
    al = check(merch.put(f"/orders/{order['id']}/allocations", json={"allocations": allocs}), "allocate the order")
    draft = al["data"]
    chk = al["allocation_check"][0] if isinstance(al["allocation_check"], list) else al["allocation_check"]
    total = draft["payload"]["emissions"]["kg_co2e_total"]
    step("order allocated, draft passport built", f"v{draft['version']} {total['value']} kg CO2e "
         f"({total['source_type']}, confidence {total['confidence']}), allocation check ok={chk.get('ok')}")
    sub = check(merch.post(f"/passports/{draft['id']}/submit", json={}), "submit for review")["data"]
    flags = sub["flags"]
    step("passport submitted for review", f"{len(flags)} plausibility flag(s): " + ", ".join(sorted({f['rule'] for f in flags})))

    # ---------------------------------------------------------------- compliance officer
    comp = api(sign_in("compliance"))
    step("compliance officer signed in")
    versions = check(comp.get(f"/orders/{order['id']}/passports"), "compliance officer reads the passport")["data"]
    current = next(v for v in versions if v["id"] == draft["id"])
    blocking = [f for f in current["flags"] if f["severity"] == "blocking"]
    review = check(comp.post(f"/passports/{draft['id']}/review", json={
        "decision": "approve", "comment": "Demo data; flags reviewed.",
        "cleared": [{"flag_id": f["id"], "note": f"Reviewed for the demo: {f['rule']}"} for f in blocking]}), "approve")["data"]
    step("passport approved by the compliance officer", f"status={review.get('status')}, cleared {len(blocking)} blocking flag(s)")

    # ---------------------------------------------------------------- factory admin
    admin = api(sign_in("admin"))
    step("factory admin signed in")
    pub = check(admin.post(f"/orders/{order['id']}/passports/{draft['version']}/publish", json={}), "publish (sign) the passport")
    slug = (pub.get("passport") or {}).get("public_slug") or pub["verify_url"].rsplit("/", 1)[-1]
    step("passport signed and published", f"key {pub.get('key_id')}, sha256 {pub.get('sha256', '')[:16]}..., {pub.get('verify_url')}")
    check(admin.post(f"/orders/{order['id']}/share", json={"buyer_org_id": BUYER_ORG}), "share with the buyer")
    step("passport shared with the buyer")

    # ---------------------------------------------------------------- buyer
    buyer = api(sign_in("buyer"))
    seen = check(buyer.get("/buyer/orders"), "buyer's orders")["data"]
    mine = [o for o in seen if (o.get("po_number") or (o.get("order") or {}).get("po_number")) == order["po_number"]]
    if not mine:
        raise StepFailed(f"buyer does not see {order['po_number']}: {json.dumps(seen)[:600]}")
    step("buyer sees the shared order and passport", order["po_number"])

    # ---------------------------------------------------------------- public verification
    page = httpx.get(f"{WEB}/p/{slug}", timeout=60, follow_redirects=True)
    if page.status_code != 200:
        raise StepFailed(f"public page: HTTP {page.status_code}")
    html = page.text
    # the drawn check mark is there only when the signature verified (components/passport/VerifiedSeal.tsx)
    label = re.search(r'seal-text[^>]*>\s*<p[^>]*>([^<]+)<', html)
    if 'class="seal-check"' not in html or not label:
        raise StepFailed(f"public page does not show the verified seal ({label.group(1).strip() if label else 'no seal found'})")
    step("public page verifies the signature", f"{WEB}/p/{slug} shows '{label.group(1).strip()}'")
    key = httpx.get(f"{WEB}/.well-known/greenthread-key", timeout=30)
    check(key, "public key endpoint")
    step("public signing key published", key.text[:120].replace("\n", " "))
    print(f"\nDemo path passed. Order {order['po_number']}, public page {WEB}/p/{slug}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except StepFailed as e:
        print(f"FAIL  {e}", file=sys.stderr)
        sys.exit(1)
