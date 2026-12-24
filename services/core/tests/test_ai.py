"""Plan 3 phase I: prompts, model routing, structured outputs with one retry, prompt
caching markers, result caching by file hash, the
monthly bill batch, the ai_usage budget guard, passport text checked against the
payload, and standards answers. All offline: the Anthropic client is
tests/fake_anthropic.py."""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage

from app import storage
from app.ai import batch, client as ai, models, passport_text, prompts, schemas
from app.ingestion import bills

from .conftest import FACTORY, ROOT
from .fake_anthropic import message, task_of, usage
from .test_assistant import ask, done, use_model

PROMPTS = ROOT / "services/core/prompts"


@pytest.fixture
def bill_llm(monkeypatch):
    monkeypatch.setenv("BILL_LLM", "on")


def new_bill(conn, data: bytes = b"%PDF-1.4 bill", ext: str = "pdf", factory: str = FACTORY) -> str:
    bid = conn.execute("insert into public.bills (factory_id) values (%s) returning id::text as id", (factory,)).fetchone()["id"]
    path = f"{factory}/{bid}.{ext}"
    storage.put("bills", path, data, "application/pdf")
    conn.execute("update public.bills set file_path = %s where id = %s", (path, bid))
    return bid


def bill_reply(**kw):
    out = {"utility": "Titas", "account_no_last4": "0937", "period_start": "2026-10-01", "period_end": "2026-10-31",
           "units": 3100, "unit": "m3", "amount_bdt": 93000.0, "confidence": 0.96}
    return {**out, **kw}


def usage_rows(conn, ref=None, task=None):
    return conn.execute("""select task, model, outcome, batch, cached_result, cost_usd::float as cost from public.ai_usage
                            where (%s::text is null or ref = %s) and (%s::text is null or task = %s) order by id""",
                        (ref, ref, task, task)).fetchall()


# ---------------------------------------------------------------------------
# Prompts, schemas, examples
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("name", ["bill_extraction", "passport_writer", "standards_qa"])
def test_schema_files_match_the_pydantic_models(name):
    assert prompts.schema_file(name) == schemas.api_schema(schemas.TASK_SCHEMAS[name]), \
        f"regenerate prompts/{name}.schema.json from app/ai/schemas.py"
    assert (PROMPTS / f"{name}.md").read_text().strip()


def test_api_schema_is_strict():
    s = schemas.api_schema(schemas.PassportText)
    assert s["additionalProperties"] is False and set(s["required"]) == {"summary_en", "summary_bn", "points"}
    point = s["$defs"]["PassportPoint"]
    assert point["additionalProperties"] is False and "maxLength" not in json.dumps(s)


def test_bill_examples_are_masked_and_valid():
    for name in prompts.BILL_EXAMPLES:
        text = (PROMPTS / "examples" / f"{name}.txt").read_text()
        for line in text.splitlines():
            if re.search(r"(?i)account|consumer no|customer code|গ্রাহক", line):
                digits = re.sub(r"\D", "", line.translate(str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")))
                assert len(digits) <= 4, f"{name}: account number not masked: {line}"
        out = schemas.BillExtraction.model_validate_json((PROMPTS / "examples" / f"{name}.json").read_text())
        assert out.account_no_last4 and len(out.account_no_last4) == 4
    assert prompts.bill_examples().count("<example") == 3


# ---------------------------------------------------------------------------
# Routing and prices
# ---------------------------------------------------------------------------
def test_model_routing(monkeypatch):
    for env in ("BILL_MODEL", "TOPIC_MODEL", "PASSPORT_MODEL", "STANDARDS_MODEL", "ASSISTANT_MODEL"):
        monkeypatch.delenv(env, raising=False)
    assert models.model_for("bill_extraction") == "claude-haiku-5-5"
    assert models.model_for("topic") == "claude-haiku-5-5"
    assert models.model_for("passport_writer") == "claude-sonnet-5-5"
    assert models.model_for("standards_qa") == "claude-sonnet-5-5"
    monkeypatch.setenv("BILL_MODEL", "claude-sonnet-5-5")
    assert models.model_for("bill_extraction") == "claude-sonnet-5-5"


def test_costs():
    assert models.cost_usd("claude-haiku-5-5", 100_000, 0) == pytest.approx(0.01)
    assert models.cost_usd("claude-sonnet-5-5", 1_000_000, 1_000_000) == pytest.approx(12.0)
    assert models.cost_usd("claude-sonnet-5-5", 0, 0, cache_read=1_000_000) == pytest.approx(0.10)
    assert models.cost_usd("claude-sonnet-5-5", 0, 0, cache_write=1_000_000) == pytest.approx(2.50)
    assert models.cost_usd("claude-haiku-5-5", 50_000, 50_000, batch=True) == pytest.approx(0.015)
    assert models.cost_usd("claude-haiku-5-5", 200_000, 0) == pytest.approx(0.10), "over 100K tokens Haiku costs 0.50/MTok"
    assert models.cost_usd("some-new-model", 1_000_000, 0) == pytest.approx(4.0), "unknown model at the highest price"


# ---------------------------------------------------------------------------
# Structured call: retry once, refusal, budget, caching markers
# ---------------------------------------------------------------------------
def bill_request():
    return bills.request(b"%PDF-1.4", "application/pdf", "TITAS GAS ...")


def test_reply_is_validated_and_retried_once(conn, fake_ai):
    replies = [bill_reply(confidence=1.7), bill_reply()]
    fake_ai.script = lambda p: replies.pop(0)
    out = ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="t-retry")
    assert out.units == 3100 and len(fake_ai.calls) == 2
    retry = fake_ai.calls[1]["messages"]
    assert retry[-1]["role"] == "user" and "confidence" in retry[-1]["content"], "the retry names the failed field"
    assert [r["outcome"] for r in usage_rows(conn, "t-retry")] == ["invalid_output", "ok"]

    fake_ai.calls.clear()
    fake_ai.script = lambda p: bill_reply(account_no_last4="12345678")      # never more than 4 digits
    with pytest.raises(ai.InvalidOutput):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="t-bad")
    assert len(fake_ai.calls) == 2, "one retry only"


def test_request_shape_routing_schema_and_cache(conn, fake_ai):
    fake_ai.script = lambda p: bill_reply()
    ai.structured_call(conn, bill_request(), factory_id=FACTORY)
    p = fake_ai.calls[0]
    assert p["model"] == "claude-haiku-5-5"
    assert p["output_config"]["format"] == {"type": "json_schema", "schema": prompts.schema_file("bill_extraction")}
    assert "temperature" not in p
    sys = p["system"]
    assert sys[0]["text"].startswith("You read utility bills") and "<example 3: reb>" in sys[1]["text"]
    assert "cache_control" not in sys[0] and sys[-1]["cache_control"] == {"type": "ephemeral"}, \
        "the prompt and few-shot examples are cached as one prefix"


def test_refusal_and_cut_off_replies(conn, fake_ai):
    fake_ai.script = lambda p: message({}, stop_reason="refusal")
    with pytest.raises(ai.Refused):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="t-ref")
    fake_ai.script = lambda p: message('{"utility": "Tit', stop_reason="max_tokens")
    with pytest.raises(ai.InvalidOutput):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="t-cut")
    assert [r["outcome"] for r in usage_rows(conn, "t-ref")] == ["refused"]


def test_usage_is_logged_with_cost(conn, fake_ai):
    fake_ai.script = lambda p: message(bill_reply(), u=usage(inp=2000, out=300, read=4000, write=0))
    ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="t-cost")
    row = conn.execute("select * from public.ai_usage where ref = 't-cost'").fetchone()
    assert (row["input_tokens"], row["output_tokens"], row["cache_read_tokens"]) == (2000, 300, 4000)
    assert float(row["cost_usd"]) == pytest.approx((2000 * 0.10 + 300 * 0.50 + 4000 * 0.01) / 1e6)
    assert row["model"] == "claude-haiku-5-5" and row["task"] == "bill_extraction"


def test_budget_guard_stops_calls(conn, fake_ai):
    conn.execute("insert into public.ai_budgets (factory_id, monthly_limit_usd) values (%s, 0.01) "
                 "on conflict (factory_id) do update set monthly_limit_usd = 0.01", (FACTORY,))
    conn.execute("insert into public.ai_usage (factory_id, task, model, cost_usd, outcome) "
                 "values (%s, 'passport_writer', 'claude-sonnet-5-5', 0.02, 'ok')", (FACTORY,))
    fake_ai.script = lambda p: bill_reply()
    with pytest.raises(ai.BudgetExceeded):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="t-budget")
    assert fake_ai.calls == [], "no call once the month's budget is spent"
    assert [r["outcome"] for r in usage_rows(conn, "t-budget")] == ["budget_blocked"]


def test_budget_exceeded_bill_falls_back_to_review(conn, fake_ai, bill_llm):
    conn.execute("insert into public.ai_budgets (factory_id, monthly_limit_usd) values (%s, 0) "
                 "on conflict (factory_id) do update set monthly_limit_usd = 0", (FACTORY,))
    out = bills.apply_to_bill(conn, new_bill(conn, b"%PDF-1.4 budget"), b"%PDF-1.4 budget", "application/pdf")
    assert out["method"] == "regex" and out["needs_review"] and fake_ai.calls == []


# ---------------------------------------------------------------------------
# Bills: result cache, tariff check
# ---------------------------------------------------------------------------
def test_same_bill_twice_calls_the_model_once(conn, fake_ai, bill_llm):
    fake_ai.script = lambda p: bill_reply()
    data = b"%PDF-1.4 titas october bill"
    first = bills.apply_to_bill(conn, new_bill(conn, data), data, "application/pdf")
    assert first["method"] == "llm" and first["status"] == "pending_review" and first["issues"] == []
    second_id = new_bill(conn, data)
    second = bills.apply_to_bill(conn, second_id, data, "application/pdf")
    assert len(fake_ai.calls) == 1, "the second upload is answered from the result cache"
    assert second["method"] == "cache" and second["fields"]["quantity"] == 3100
    assert second["status"] == "pending_review" and any(i.startswith("duplicate_of_bill_") for i in second["issues"]), \
        "a duplicate is held for review so its energy is not counted twice"
    hashes = conn.execute("select count(distinct file_hash) as n from public.bills where file_hash = %s",
                          (bills.file_hash(data),)).fetchone()
    assert hashes["n"] == 1
    assert usage_rows(conn, second_id) == [{"task": "bill_extraction", "model": "claude-haiku-5-5", "outcome": "cache_hit",
                                            "batch": False, "cached_result": True, "cost": 0.0}]


# The electricity bill check (energy + demand charge within 15% of the billed amount
# before VAT, by BERC class) is tested in test_tariffs.py.


def test_energy_source_comes_from_python_not_the_model():
    assert bills.source_of("Dhaka Electric Supply (DESCO)", None) == "grid_electricity"
    assert bills.source_of("তিতাস / TITAS GAS", "m3") == "natural_gas"
    assert bills.source_of("Gazipur Palli Bidyut Samity-1", "kWh") == "grid_electricity"
    assert bills.source_of(None, "m3") == "natural_gas" and bills.source_of("Unknown", None) is None


# ---------------------------------------------------------------------------
# Monthly batch
# ---------------------------------------------------------------------------
def test_monthly_batch_leaves_decided_bills_alone(conn, fake_ai, bill_llm):
    conn.execute("update public.bills set extraction_status = 'done' where extraction_status in ('queued', 'batched')")
    ids = []
    for i in range(3):
        data = f"%PDF-1.4 decided bill {i}".encode()
        ids.append(new_bill(conn, data))
        bills.apply_to_bill(conn, ids[-1], data, "application/pdf", defer=True)

    def status(bid):
        return conn.execute("select status::text as s from public.bills where id = %s", (bid,)).fetchone()["s"]

    conn.execute("update public.bills set status = 'rejected' where id = %s", (ids[0],))
    assert batch.submit_bills(conn)["submitted"] == 2, "a bill rejected while queued is not sent"
    conn.execute("update public.bills set status = 'rejected' where id = %s", (ids[1],))
    fake_ai.batch_script = lambda r: ("succeeded", bill_reply(period_start="2024-05-01", period_end="2024-05-31"))
    for bid in fake_ai.messages.batches.status:
        fake_ai.messages.batches.status[bid] = "ended"
    assert batch.collect(conn)["review"] == 1
    assert [status(b) for b in ids] == ["rejected", "rejected", "pending_review"], "a decision is never undone by the batch"


def test_monthly_batch_extracts_queued_bills(conn, fake_ai, bill_llm):
    conn.execute("update public.bills set extraction_status = 'done' where extraction_status in ('queued', 'batched')")
    ids = []
    for i in range(3):
        data = f"%PDF-1.4 batch bill {i}".encode()
        bid = new_bill(conn, data)
        assert bills.apply_to_bill(conn, bid, data, "application/pdf", defer=True)["extraction_status"] == "queued"
        ids.append(bid)
    assert fake_ai.calls == []

    out = batch.submit_bills(conn)
    assert out["submitted"] == 3
    reqs = next(iter(fake_ai.messages.batches.created.values()))
    assert {r["custom_id"] for r in reqs} == set(ids)
    p = reqs[0]["params"]
    assert p["model"] == "claude-haiku-5-5" and "fallbacks" not in p and p["system"][-1]["cache_control"]
    assert p["output_config"]["format"]["schema"] == prompts.schema_file("bill_extraction")
    assert conn.execute("select count(*) as n from public.bills where id = any(%s::uuid[]) and extraction_status = 'batched'",
                        (ids,)).fetchone()["n"] == 3

    # still running: nothing collected
    assert batch.collect(conn)["batches"] == 0

    results = {ids[0]: ("succeeded", bill_reply(period_start="2024-01-01", period_end="2024-01-31")),
               ids[1]: ("succeeded", bill_reply(units=-5)), ids[2]: ("expired", None)}
    fake_ai.batch_script = lambda r: results[r["custom_id"]]
    # the one normal retry for the invalid reply
    fake_ai.script = lambda p: bill_reply(units=2900, period_start="2024-02-01", period_end="2024-02-29")
    for bid in fake_ai.messages.batches.status:
        fake_ai.messages.batches.status[bid] = "ended"
    got = batch.collect(conn)
    assert got == {"batches": 1, "review": 2, "requeued": 1, "fallback": 0}
    rows = {r["id"]: r for r in conn.execute("select id::text as id, extraction_status, status::text as status, quantity::float as q, "
                                             "extracted ->> 'method' as method from public.bills where id = any(%s::uuid[])",
                                             (ids,)).fetchall()}
    assert rows[ids[0]]["method"] == "llm_batch" and rows[ids[0]]["q"] == 3100
    assert rows[ids[1]]["method"] == "llm" and rows[ids[1]]["q"] == 2900, "invalid batch reply retried once directly"
    assert rows[ids[2]]["extraction_status"] == "queued", "expired requests go back to the queue"
    u = usage_rows(conn, ids[0])
    assert u[0]["batch"] and u[0]["cost"] == pytest.approx(models.cost_usd("claude-haiku-5-5", 1000, 200, batch=True))


# ---------------------------------------------------------------------------
# Passport text
# ---------------------------------------------------------------------------
@pytest.fixture
def passport(conn):
    return conn.execute("select id::text as id, payload from public.passports where payload ->> 'schema' = 'greenthread.passport/2' "
                        "order by created_at limit 1").fetchone()


def good_text(payload):
    kg = payload["emissions"]["kg_co2e_total"]["value"]
    per = payload["emissions"]["kg_co2e_per_piece"]["value"]
    return {"summary_en": f"This order emitted {kg} kg CO2e in total, or {per} kg CO2e per piece.",
            "summary_bn": f"এই অর্ডারে মোট {kg} কেজি CO2e নির্গমন হয়েছে।",
            "points": [{"text": f"Total emissions were {kg} kg CO2e.", "source_ref": "emissions.kg_co2e_total"},
                       {"text": f"Each piece carries {per} kg CO2e.", "source_ref": "emissions.kg_co2e_per_piece"}]}


def test_passport_text_with_a_number_not_in_the_payload_is_regenerated(conn, fake_ai, passport):
    payload = passport["payload"]
    bad = good_text(payload) | {"summary_en": "This order emitted 987654.3 kg CO2e, which is very low."}
    replies = [bad, good_text(payload)]
    fake_ai.script = lambda p: replies.pop(0)
    out = passport_text.generate(conn, passport["id"], None)
    assert out["status"] == "verified" and out["attempts"] == 2
    second = fake_ai.calls[1]["messages"][0]["content"]
    assert "987654.3" in second and "rejected" in second, "the regeneration says what was wrong"
    p = fake_ai.calls[0]
    assert p["model"] == "claude-sonnet-5-5" and "Bangladesh emission factors" in p["system"][-1]["text"]
    assert p["system"][-1]["cache_control"], "prompt and emission-factor table cached"
    row = conn.execute("select t.status, t.payload_digest = public.payload_digest(p.payload) as same from public.passport_texts t "
                       "join public.passports p on p.id = t.passport_id where t.id = %s", (out["id"],)).fetchone()
    assert row["status"] == "verified" and row["same"]


def test_passport_text_rejected_after_three_attempts(conn, fake_ai, passport):
    payload = passport["payload"]
    fake_ai.script = lambda p: good_text(payload) | {
        "points": [{"text": "Total emissions were 1.23456 t.", "source_ref": "emissions.kg_co2e_total"},
                   {"text": "Made in 2 places.", "source_ref": "emissions.no_such_figure"}]}
    out = passport_text.generate(conn, passport["id"], None)
    assert out["status"] == "rejected" and out["attempts"] == 3 and len(fake_ai.calls) == 3
    assert any("1.23456" in p for p in out["problems"]) and any("no_such_figure" in p for p in out["problems"])
    row = conn.execute("select summary_en, points from public.passport_texts where id = %s", (out["id"],)).fetchone()
    assert row["summary_en"] is None and row["points"] == []


def test_passport_text_check_allows_rounding_and_percent(passport):
    payload = copy.deepcopy(passport["payload"])
    kg = payload["emissions"]["kg_co2e_total"]["value"]
    share = payload["emissions"]["shared_output_share"]
    t = schemas.PassportText.model_validate(good_text(payload) | {
        "summary_en": f"About {round(kg)} kg CO2e; shared loads were {round(share * 100)}% of output."})
    assert passport_text.check(t, payload) == []
    # a fixed total: the seeded one follows the clock, and near 12 t it matched the "12" of a date in the payload
    payload["emissions"]["kg_co2e_total"]["value"] = 987654.321
    t = schemas.PassportText.model_validate(good_text(payload) | {"summary_en": "About 987.65 t CO2e in total."})
    assert passport_text.check(t, payload), "unit conversion is not allowed: only numbers from the payload"


def test_passport_text_endpoint_roles(client, user_headers, passport, fake_ai):
    fake_ai.script = lambda p: good_text(passport["payload"])
    r = client.post("/ai/passport-text", json={"passport_id": passport["id"]}, headers=user_headers("energy"))
    assert r.status_code == 404, "energy managers do not write passport text"
    r = client.post("/ai/passport-text", json={"passport_id": passport["id"]}, headers=user_headers("admin_b"))
    assert r.status_code == 404
    r = client.post("/ai/passport-text", json={"passport_id": passport["id"]}, headers=user_headers("merch"))
    assert r.status_code == 200 and r.json()["status"] == "verified", r.text


# ---------------------------------------------------------------------------
# Assistant: standards answers, budget, usage
# ---------------------------------------------------------------------------
@pytest.fixture
def scope3_doc(client, headers, conn):
    text = ("Scope 3 Standard. Scope 3 emissions are all indirect emissions in the value chain of the reporting company. "
            "Scope 3 has 15 categories, including purchased goods and services.")
    r = client.post("/assistant/documents", headers=headers, files={"file": ("s3.txt", text.encode(), "text/plain")},
                    data={"title": "Scope 3 Standard (phase I test)", "doc_type": "standard", "topics": "scope3", "year": "2011"})
    assert r.status_code == 201
    yield r.json()["document_id"]
    conn.execute("delete from public.kb_documents where id = %s", (r.json()["document_id"],))
    conn.commit()


def never_called(messages):
    raise AssertionError("the tool agent must not be called")


@pytest.mark.parametrize("reply,outcome", [
    ({"answer": "Scope 3 has 15 categories [D1].", "citations": ["D1"], "found": True}, "ok"),
    ({"answer": "Not found in the knowledge base.", "citations": [], "found": False}, "not_found_kb"),
    ({"answer": "Scope 3 has 17 categories [D1].", "citations": ["D1"], "found": True}, "unverified"),
    ({"answer": "Scope 3 has 15 categories [D7].", "citations": ["D7"], "found": True}, "not_found_kb"),
])
def test_standards_answers_are_checked(client, user_headers, scope3_doc, fake_ai, monkeypatch, reply, outcome):
    use_model(monkeypatch, never_called)
    fake_ai.script = lambda p: reply
    _, events = ask(client, user_headers, "How many categories does Scope 3 have in the value chain standard?")
    d = done(events)
    assert d["outcome"] == outcome and d["route"] == "standards_qa"
    p = fake_ai.calls[-1]
    assert p["model"] == "claude-sonnet-5-5" and p["system"][-1]["cache_control"]
    assert p["messages"][0]["content"].count("\n[D") <= 4, "never more than 4 passages"
    if outcome == "ok":
        assert d["citations"][0]["year"] == 2011


def test_assistant_stops_when_the_budget_is_spent(client, user_headers, conn, monkeypatch):
    conn.execute("insert into public.ai_budgets (factory_id, monthly_limit_usd) values (%s, 0) "
                 "on conflict (factory_id) do update set monthly_limit_usd = 0", (FACTORY,))
    conn.commit()
    try:
        use_model(monkeypatch, never_called)
        _, events = ask(client, user_headers, "How much electricity did we use last week?")
        err = next(d for e, d in events if e == "error")
        assert err["code"] == "ai_budget_exceeded"
    finally:
        conn.execute("delete from public.ai_budgets where factory_id = %s", (FACTORY,))
        conn.execute("delete from public.ai_usage where outcome = 'budget_blocked' and task = 'assistant'")
        conn.commit()


def test_data_agent_usage_is_logged(client, user_headers, conn, monkeypatch):
    def script(messages):
        m = AIMessage("NOT_FOUND")
        m.usage_metadata = {"input_tokens": 1500, "output_tokens": 20, "total_tokens": 1520,
                            "input_token_details": {"cache_read": 1000}}
        return m

    use_model(monkeypatch, script)
    before = conn.execute("select count(*) as n from public.ai_usage where task = 'assistant'").fetchone()["n"]
    ask(client, user_headers, "How much electricity did we use last week?")
    rows = conn.execute("select input_tokens, cache_read_tokens, model from public.ai_usage where task = 'assistant' "
                        "order by id desc").fetchall()
    assert len(rows) == before + 1
    assert rows[0] == {"input_tokens": 500, "cache_read_tokens": 1000, "model": "claude-sonnet-5-5"}


def test_task_names_cover_the_usage_table():
    sql = (ROOT / "supabase/migrations/20261207000005_ai_costs.sql").read_text()
    for routes in models.ROUTES.values():
        for task in routes:
            assert f"'{task}'" in sql
    assert set(models.ROUTES["gemini"]) == set(models.ROUTES["anthropic"]), "both providers route every task"
    assert task_of({"system": [{"text": prompts.text("standards_qa")}]}) == "standards_qa"
