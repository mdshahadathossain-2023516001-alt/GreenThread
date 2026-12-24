"""Plan 3 phase J: the GreenThread MCP server at /mcp (streamable HTTP, JSON-RPC).

Checks from the plan:
  * each tool returns the same numbers as the matching /api/v1 route (the same SQL
    function or service the route calls);
  * a buyer token calling calculate_emissions is refused; verify_passport works
    without a token;
  * generate_passport never produces a published passport;
  * a tool called for a factory the user does not belong to returns "not
    permitted" and is logged; inputs are logged only as a hash;
  * no tool can delete or publish.
"""
from __future__ import annotations

import base64
import hashlib
import importlib.util
import json
import sys
import time
import uuid
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import jwt
import pytest

from .conftest import FACTORY, FACTORY_B, ROOT, USERS

sys.path.insert(0, str(ROOT / "services/mcp"))

H = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
BUYER = "c1000000-0000-4000-8000-0000000000b9"
_ids = iter(range(1, 10_000))


@pytest.fixture(scope="module")
def mcp_client(database):
    from starlette.testclient import TestClient

    from greenthread_mcp.asgi import app

    with TestClient(app) as c:
        yield c


def token(user: str) -> str:
    uid = USERS[user][0] if user in USERS else user
    return jwt.encode({"sub": uid, "role": "authenticated", "aud": "authenticated", "exp": int(time.time()) + 3600},
                      "test-jwt-secret-with-at-least-32-bytes", algorithm="HS256")


def rpc(client, method, params=None, user=None, raw_token=None):
    headers = dict(H)
    if user or raw_token:
        headers["authorization"] = f"Bearer {raw_token or token(user)}"
    r = client.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params or {}})
    assert r.status_code == 200, r.text
    body = r.json()
    assert "error" not in body, body
    return body["result"]


def call(client, tool, args, user=None, raw_token=None):
    res = rpc(client, "tools/call", {"name": tool, "arguments": args}, user=user, raw_token=raw_token)
    text = res["content"][0]["text"] if res.get("content") else ""
    return res, (res.get("structuredContent") if not res.get("isError") else None), text


def last_log(conn, tool):
    return conn.execute("select user_id::text as user_id, factory_id::text as factory_id, tool, input_hash, status, duration_ms "
                        "from public.mcp_tool_calls where tool = %s order by id desc limit 1", (tool,)).fetchone()


# ---------------------------------------------------------------------------
# The tool list: six tools, nothing that deletes or publishes
# ---------------------------------------------------------------------------
def test_six_tools_and_none_deletes_or_publishes(mcp_client):
    init = rpc(mcp_client, "initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                          "clientInfo": {"name": "test", "version": "1"}})
    assert init["serverInfo"]["name"] == "greenthread" and "drafts" in init["instructions"]
    tools = {t["name"]: t for t in rpc(mcp_client, "tools/list")["tools"]}
    assert set(tools) == {"extract_bill", "calculate_emissions", "detect_anomalies", "suggest_schedule",
                          "generate_passport", "verify_passport"}
    for name, t in tools.items():
        assert not any(w in name for w in ("delete", "publish", "remove", "approve")), name
        assert t["annotations"]["destructiveHint"] is False, name
        assert "ctx" not in t["inputSchema"]["properties"], "the request context is not a tool input"
        assert t.get("outputSchema"), f"{name} has a structured output schema"
    for name in ("calculate_emissions", "detect_anomalies", "verify_passport"):
        assert tools[name]["annotations"]["readOnlyHint"] is True


# ---------------------------------------------------------------------------
# calculate_emissions
# ---------------------------------------------------------------------------
def test_calculate_emissions_matches_the_dashboard_function(mcp_client, conn):
    z = ZoneInfo("Asia/Dhaka")
    first = datetime.now(z).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    month_start = (first - timedelta(days=1)).replace(day=1)
    month = month_start.strftime("%Y-%m")
    res, out, text = call(mcp_client, "calculate_emissions", {"factory_id": FACTORY, "month": month}, user="merch")
    assert not res["isError"], text

    # the same function, group and window as GET /api/v1/factories/{id}/emissions?group=source
    rows = conn.execute("select energy_source::text as s, energy, kg_co2e from public.emissions_summary(%s, %s, %s, array['source'])",
                        (FACTORY, month_start, first)).fetchall()
    expect = {r["s"]: r for r in rows}
    assert expect, "seeded data covers last month"
    got = {s["energy_source"]: s for s in out["by_source"]}
    assert set(got) == set(expect)
    for s, r in expect.items():
        assert got[s]["kg_co2e"] == pytest.approx(r["kg_co2e"]) and got[s]["energy"] == pytest.approx(r["energy"])
        assert got[s]["t_co2e"] == pytest.approx(r["kg_co2e"] / 1000, abs=5.1e-7)      # the tool rounds to 6 decimals
        assert got[s]["factors"] and all(f["factor_id"] and f["source_name"] for f in got[s]["factors"])
    assert out["total_kg_co2e"] == pytest.approx(sum(r["kg_co2e"] for r in rows))
    assert out["period_start"].startswith(month_start.date().isoformat())

    log = last_log(conn, "calculate_emissions")
    assert log["status"] == "ok" and log["user_id"] == USERS["merch"][0] and log["factory_id"] == FACTORY
    assert log["input_hash"] == hashlib.sha256(json.dumps({"tool": "calculate_emissions", "factory_id": FACTORY,
                                                           "month": month}, sort_keys=True).encode()).hexdigest()


def test_buyer_and_outsiders_are_refused_and_logged(mcp_client, conn):
    conn.execute("insert into auth.users (id, email) values (%s, 'buyer.mcp@test') on conflict do nothing", (BUYER,))
    conn.commit()
    res, _, text = call(mcp_client, "calculate_emissions", {"factory_id": FACTORY, "month": "2026-01"}, user=BUYER)
    assert res["isError"] and text.endswith(": not permitted")
    log = last_log(conn, "calculate_emissions")
    assert (log["status"], log["user_id"], log["factory_id"]) == ("not_permitted", BUYER, FACTORY)

    res, _, text = call(mcp_client, "calculate_emissions", {"factory_id": FACTORY, "month": "2026-01"}, user="admin_b")
    assert res["isError"] and text.endswith(": not permitted"), "factory B's admin cannot read factory A"
    res, _, text = call(mcp_client, "calculate_emissions", {"factory_id": str(uuid.uuid4()), "month": "2026-01"}, user="merch")
    assert res["isError"] and text.endswith(": not permitted"), "an unknown factory looks the same as someone else's"

    res, _, text = call(mcp_client, "calculate_emissions", {"factory_id": FACTORY, "month": "2026-01"})
    assert res["isError"] and "sign in" in text and last_log(conn, "calculate_emissions")["status"] == "unauthenticated"
    expired = jwt.encode({"sub": USERS["merch"][0], "role": "authenticated", "aud": "authenticated", "exp": int(time.time()) - 60},
                         "test-jwt-secret-with-at-least-32-bytes", algorithm="HS256")
    res, _, text = call(mcp_client, "calculate_emissions", {"factory_id": FACTORY, "month": "2026-01"}, raw_token=expired)
    assert res["isError"] and "expired" in text
    forged = jwt.encode({"sub": USERS["admin"][0], "role": "authenticated", "aud": "authenticated",
                         "exp": int(time.time()) + 60}, "x" * 40, algorithm="HS256")
    res, _, text = call(mcp_client, "calculate_emissions", {"factory_id": FACTORY, "month": "2026-01"}, raw_token=forged)
    assert res["isError"] and "invalid" in text, "a token not signed by the project is rejected"


# ---------------------------------------------------------------------------
# detect_anomalies
# ---------------------------------------------------------------------------
def test_detect_anomalies_reads_the_lines_anomalies(mcp_client, conn):
    line = conn.execute("select id::text as id from public.lines where factory_id = %s order by name limit 1", (FACTORY,)).fetchone()["id"]
    t0 = datetime.now(ZoneInfo("Asia/Dhaka")).replace(minute=0, second=0, microsecond=0) - timedelta(days=2)
    conn.execute("""insert into public.anomalies (factory_id, line_id, kind, start_ts, end_ts, score, excess_kwh, evidence)
                    values (%s, %s, 'night_load', %s, %s, 2.5, 41.0, '{"baseline_kw": 3.1, "confidence": 0.8}')
                    on conflict do nothing""", (FACTORY, line, t0, t0 + timedelta(hours=3)))
    conn.commit()
    res, out, text = call(mcp_client, "detect_anomalies", {"line_id": line}, user="energy")
    assert not res["isError"], text
    mine = [a for a in out["alerts"] if a["type"] == "night_load" and a["excess_kwh"] == 41.0]
    assert mine and mine[0]["confidence"] == 0.8 and mine[0]["evidence"]["baseline_kw"] == 3.1
    db = conn.execute("select count(*) as n from public.anomalies where line_id = %s and end_ts >= now() - interval '31 days'",
                      (line,)).fetchone()["n"]
    assert len(out["alerts"]) == min(db, 200)

    res, _, text = call(mcp_client, "detect_anomalies", {"line_id": line}, user="admin_b")
    assert res["isError"] and text.endswith(": not permitted")
    assert last_log(conn, "detect_anomalies")["factory_id"] == FACTORY
    res, _, text = call(mcp_client, "detect_anomalies", {"line_id": line, "start": "2026-05-02", "end": "2026-05-01"}, user="energy")
    assert res["isError"] and "start" in text and last_log(conn, "detect_anomalies")["status"] == "invalid"


# ---------------------------------------------------------------------------
# suggest_schedule
# ---------------------------------------------------------------------------
def test_suggest_schedule_saves_a_draft_with_the_routes_numbers(mcp_client, conn):
    day = (datetime.now(ZoneInfo("Asia/Dhaka")).date() + timedelta(days=3)).isoformat()
    res, _, text = call(mcp_client, "suggest_schedule", {"factory_id": FACTORY, "date": day}, user="merch")
    assert res["isError"] and text.endswith(": not permitted"), "merchandisers do not plan loads"
    res, out, text = call(mcp_client, "suggest_schedule", {"factory_id": FACTORY, "date": day}, user="energy")
    assert not res["isError"], text
    assert out["schedule_status"] == "draft"
    # GET /api/v1/factories/{id}/schedules?date= reads this row
    row = conn.execute("select status::text as status, peak_kw_before, peak_kw_after, cost_bdt_before, cost_bdt_after "
                       "from public.schedules where id = %s", (out["schedule_id"],)).fetchone()
    assert row["status"] == "draft"
    assert out["peak_kw_before"] == pytest.approx(row["peak_kw_before"]) and out["peak_kw_after"] == pytest.approx(row["peak_kw_after"])
    assert out["cost_bdt_after"] == pytest.approx(row["cost_bdt_after"])
    assert out["peak_kw_after"] <= out["peak_kw_before"] + 1e-6


# ---------------------------------------------------------------------------
# generate_passport
# ---------------------------------------------------------------------------
@pytest.fixture
def fresh_order(conn):
    oid = str(uuid.uuid4())
    line = conn.execute("select id::text as id from public.lines where factory_id = %s order by name limit 1", (FACTORY,)).fetchone()["id"]
    end = datetime.now(ZoneInfo("Asia/Dhaka")).replace(minute=0, second=0, microsecond=0) - timedelta(days=5)
    buyer_org = conn.execute("select id from public.buyer_orgs limit 1").fetchone()
    conn.execute("""insert into public.orders (id, factory_id, buyer_org_id, po_number, product, pieces, start_date, end_date)
                    values (%s, %s, %s, %s, 'Tee', 1000, %s, %s)""",
                 (oid, FACTORY, buyer_org["id"] if buyer_org else None, f"PO-MCP-{oid[:6]}", (end - timedelta(days=1)).date(), end.date()))
    # allocations straight into the table, so no draft exists before the tool runs
    conn.execute("""insert into public.order_allocations (order_id, factory_id, line_id, period_start, period_end, machine_hours)
                    values (%s, %s, %s, %s, %s, 6)""", (oid, FACTORY, line, end - timedelta(hours=8), end))
    conn.commit()
    return oid


def test_generate_passport_creates_a_draft_never_published(mcp_client, conn, fresh_order):
    res, _, text = call(mcp_client, "generate_passport", {"order_id": fresh_order}, user="energy")
    assert res["isError"] and text.endswith(": not permitted")
    res, out, text = call(mcp_client, "generate_passport", {"order_id": fresh_order}, user="merch")
    assert not res["isError"], text
    assert out["created"] and out["status"] == "draft" and "compliance officer" in out["next_step"]
    p = conn.execute("select status::text as status, payload from public.passports where id = %s", (out["passport_id"],)).fetchone()
    assert p["status"] == "draft"
    # the order footprint route reads these payload figures
    assert out["kg_co2e_total"] == pytest.approx(p["payload"]["emissions"]["kg_co2e_total"]["value"])
    assert out["kg_co2e_per_piece"] == pytest.approx(p["payload"]["emissions"]["kg_co2e_per_piece"]["value"])

    res, again, _ = call(mcp_client, "generate_passport", {"order_id": fresh_order}, user="merch")
    assert again["passport_id"] == out["passport_id"] and not again["created"], "the open passport is returned, not replaced"
    assert conn.execute("select count(*) as n from public.passports where order_id = %s and status = 'published'",
                        (fresh_order,)).fetchone()["n"] == 0


# ---------------------------------------------------------------------------
# extract_bill
# ---------------------------------------------------------------------------
def test_extract_bill_creates_a_draft_for_review(mcp_client, conn, fake_ai, monkeypatch):
    monkeypatch.setenv("BILL_LLM", "on")
    fake_ai.script = lambda p: {"utility": "Titas", "account_no_last4": "0937", "period_start": "2023-10-01",
                                "period_end": "2023-10-31", "units": 3100, "unit": "m3", "amount_bdt": 93000.0, "confidence": 0.98}
    pdf = b"%PDF-1.4 mcp titas bill"
    args = {"factory_id": FACTORY, "content_type": "application/pdf", "file_base64": base64.b64encode(pdf).decode()}
    res, _, text = call(mcp_client, "extract_bill", args, user="merch")
    assert res["isError"] and text.endswith(": not permitted")
    res, out, text = call(mcp_client, "extract_bill", args, user="energy")
    assert not res["isError"], text
    assert out["status"] == "pending_review" and out["units"] == 3100 and out["confidence"] >= 0.9, \
        "even a confident extraction stays a draft for review"
    bill = conn.execute("select status::text as status, uploaded_by::text as by, file_hash from public.bills where id = %s",
                        (out["bill_id"],)).fetchone()
    assert bill == {"status": "pending_review", "by": USERS["energy"][0], "file_hash": hashlib.sha256(pdf).hexdigest()}
    log = last_log(conn, "extract_bill")
    assert log["status"] == "ok" and len(log["input_hash"]) == 64
    assert conn.execute("select count(*) as n from public.mcp_tool_calls where input_hash like %s",
                        (base64.b64encode(pdf).decode()[:10] + "%",)).fetchone()["n"] == 0, "the file is not copied into the log"

    res, _, text = call(mcp_client, "extract_bill", {**args, "file_base64": "not base64!!"}, user="energy")
    assert res["isError"] and "base64" in text


# ---------------------------------------------------------------------------
# verify_passport
# ---------------------------------------------------------------------------
def _verifier():
    spec = importlib.util.spec_from_file_location("vp", ROOT / "scripts/verify_passport.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture
def published(conn, fresh_order):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    vp = _verifier()
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
    key = Ed25519PrivateKey.generate()
    kid = f"mcp-test-{uuid.uuid4().hex[:6]}"
    conn.execute("insert into public.signing_keys (key_id, public_key) values (%s, %s)",
                 (kid, b64(key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))))
    d = conn.execute("select id::text as id, version, payload from public.allocate_order(%s)", (fresh_order,)).fetchone()
    conn.execute("select set_config('app.reviewing', 'on', true)")
    conn.execute("update public.passports set status = 'in_review', submitted_at = now() where id = %s", (d["id"],))
    conn.execute("update public.passports set status = 'approved', approved_by = %s, approved_at = now() where id = %s",
                 (USERS["admin"][0], d["id"]))
    conn.execute("select set_config('app.reviewing', 'off', true)")
    payload = {**d["payload"], "passport": {"version": d["version"], "key_id": kid}}
    digest = hashlib.sha256(vp.canonicalize(payload).encode()).digest()
    slug = f"mcp{uuid.uuid4().hex[:10]}"
    conn.execute("select public.publish_passport(%s, %s::jsonb, %s, %s, %s, %s, now(), %s)",
                 (d["id"], json.dumps(payload), digest.hex(), b64(key.sign(digest)), kid, slug, USERS["admin"][0]))
    conn.commit()
    return {"id": d["id"], "slug": slug, "sha256": digest.hex(), "key_id": kid}


def test_verify_passport_works_without_a_token(mcp_client, conn, published):
    res, out, text = call(mcp_client, "verify_passport", {"public_slug": published["slug"]})
    assert not res["isError"], text
    assert out["valid"] and out["hash_matches"] and out["signature_valid"]
    assert out["sha256"] == published["sha256"] and out["signer"] == published["key_id"] and out["published_at"]
    log = last_log(conn, "verify_passport")
    assert log["status"] == "ok" and log["user_id"] is None

    res, out2, _ = call(mcp_client, "verify_passport", {"passport_id": published["id"]}, user="admin_b")
    assert out2["valid"] and out2["public_slug"] == published["slug"], "anyone can verify a published passport"

    # a tampered copy fails. Published passports are read-only, so simulate someone
    # editing the database directly: the superuser bypasses the guard trigger.
    conn.execute("set local session_replication_role = replica")
    conn.execute("""update public.passports set payload = jsonb_set(payload, '{order,pieces}', '999999') where id = %s""",
                 (published["id"],))
    conn.commit()
    res, bad, _ = call(mcp_client, "verify_passport", {"public_slug": published["slug"]})
    assert not bad["valid"] and bad["hash_matches"] is False and "hash" in bad["reason"]

    res, nf, _ = call(mcp_client, "verify_passport", {"public_slug": "no-such-passport"})
    assert not nf["valid"] and not nf["found"] and last_log(conn, "verify_passport")["status"] == "not_found"
    res, _, text = call(mcp_client, "verify_passport", {})
    assert res["isError"] and "either" in text


def test_draft_passports_cannot_be_verified(mcp_client, conn, fresh_order):
    d = conn.execute("select id::text as id from public.allocate_order(%s)", (fresh_order,)).fetchone()
    conn.commit()
    res, out, _ = call(mcp_client, "verify_passport", {"passport_id": d["id"]})
    assert not out["found"] and not out["valid"], "drafts are not public"
