"""Compliance assistant: citations, numbers from tools, not-found, isolation, threads.

The chat model is a scripted stand-in (no API calls in tests); retrieval uses
the offline hashing embeddings. Tools and search run against the real test
database as the asking user, so row-level security is exercised for real.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from app.assistant import agent

from .conftest import FACTORY, FACTORY_B, USERS


class ScriptedModel(BaseChatModel):
    """Answers with a function of the conversation so far."""

    script: object

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        return ChatResult(generations=[ChatGeneration(message=self.script(messages))])


def use_model(monkeypatch, script):
    monkeypatch.setattr(agent, "get_chat_model", lambda: ScriptedModel(script=script))


def sse(body: str) -> list[tuple[str, dict]]:
    out = []
    for block in body.strip().split("\n\n"):
        ev = re.search(r"^event: (.+)$", block, re.M).group(1)
        data = json.loads(re.search(r"^data: (.+)$", block, re.M).group(1))
        out.append((ev, data))
    return out


def ask(client, user_headers, question, user="energy", factory=FACTORY, thread_id=None):
    r = client.post("/assistant/ask", json={"factory_id": factory, "question": question, "thread_id": thread_id},
                    headers=user_headers(user))
    return r, (sse(r.text) if r.status_code == 200 else [])


def done(events):
    return next(d for e, d in events if e == "done")


def never_called(messages):
    raise AssertionError("the tool agent must not be called")


def tool_result(messages) -> dict:
    tm = [m for m in messages if isinstance(m, ToolMessage)][-1]
    return json.loads(tm.content.split("] ", 1)[1])


def test_last_week_emissions_match_emissions_hourly(client, user_headers, conn, monkeypatch):
    tz = ZoneInfo("Asia/Dhaka")
    today = datetime.now(tz).date()
    start, end = today - timedelta(days=7), today - timedelta(days=1)

    def script(messages):
        if not any(isinstance(m, ToolMessage) for m in messages):
            return AIMessage("", tool_calls=[{"name": "get_emissions", "id": "c1",
                                              "args": {"start": start.isoformat(), "end": end.isoformat()}}])
        res = tool_result(messages)
        return AIMessage(f"Last week the factory emitted {res['total_kg_co2e']:,.2f} kg CO2e "
                         f"({res['total_t_co2e']} t) [T1].")

    use_model(monkeypatch, script)
    r, events = ask(client, user_headers, "How much CO2 did we emit last week?")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    kinds = [e for e, _ in events]
    assert kinds[0] == "thread" and "tool" in kinds and "token" in kinds and kinds[-1] == "done"
    d = done(events)
    assert d["not_found"] is False and d["outcome"] == "ok"

    expected = conn.execute(
        "select sum(kg_co2e) as kg from public.emissions_hourly where factory_id = %s and hour >= %s and hour < %s",
        (FACTORY, datetime.combine(start, time(0), tz), datetime.combine(end + timedelta(days=1), time(0), tz))).fetchone()["kg"]
    assert expected > 0
    shown = float(re.search(r"emitted ([\d,]+\.\d+) kg", d["text"]).group(1).replace(",", ""))
    assert shown == round(float(expected), 2)
    assert d["citations"][0]["type"] == "tool" and d["citations"][0]["tool"] == "get_emissions"
    assert d["citations"][0]["source"] == "emissions_hourly"


def test_energy_per_piece_compares_with_the_week_before(client, user_headers, conn, monkeypatch):
    tz = ZoneInfo("Asia/Dhaka")
    today = datetime.now(tz).date()
    start, end = today - timedelta(days=7), today - timedelta(days=1)
    seen = {}

    def script(messages):
        if not any(isinstance(m, ToolMessage) for m in messages):
            return AIMessage("", tool_calls=[{"name": "get_energy_per_piece", "id": "c1",
                                              "args": {"start": start.isoformat(), "end": end.isoformat()}}])
        seen.update(tool_result(messages))
        w = next(r for r in seen["lines"] if r["line"] == "Washing 1")
        return AIMessage(f"Washing 1 used {w['period']['kwh_per_piece']} kWh per piece, "
                         f"a change of {w['change_percent']}% [T1].")

    use_model(monkeypatch, script)
    _, events = ask(client, user_headers, "Why did kWh per piece rise last week?")
    d = done(events)
    assert d["outcome"] == "ok" and d["citations"][0]["tool"] == "get_energy_per_piece"

    def expected(first, last):
        return conn.execute(
            """select (select sum(e.energy) from public.emissions_hourly e where e.line_id = l.id and e.unit = 'kWh'
                         and e.hour >= %s and e.hour < %s)
                    / (select sum(p.pieces) from public.production_logs p where p.line_id = l.id and p.date between %s and %s) as v
                 from public.lines l where l.factory_id = %s and l.name = 'Washing 1'""",
            (datetime.combine(first, time(0), tz), datetime.combine(last + timedelta(days=1), time(0), tz), first, last, FACTORY),
        ).fetchone()["v"]

    now, before = expected(start, end), expected(start - timedelta(days=7), start - timedelta(days=1))
    w = next(r for r in seen["lines"] if r["line"] == "Washing 1")
    assert w["period"]["kwh_per_piece"] == round(now, 4) and w["previous_period"]["kwh_per_piece"] == round(before, 4)
    assert w["change_percent"] == round((now / before - 1) * 100, 1)
    assert seen["compared_with"] == {"from": (start - timedelta(days=7)).isoformat(), "to": (start - timedelta(days=1)).isoformat()}
    # largest rise first; loads that make no pieces are listed as energy only
    changes = [r["change_percent"] for r in seen["lines"]]
    assert changes == sorted(changes, reverse=True)
    assert "Utilities" in [s["name"] for s in seen["without_pieces"]] and "Utilities" not in [r["line"] for r in seen["lines"]]


def test_energy_per_piece_without_data_and_across_factories(conn, client):
    from app.assistant.tools import build_tools

    def call(user, factory, **args):
        uid = USERS[user][0]
        tools = {t.name: t for t in build_tools(conn, {"sub": uid, "role": "authenticated"}, factory, "Asia/Dhaka")}
        return json.loads(tools["get_energy_per_piece"].invoke(args))

    empty = call("energy", FACTORY, start="2019-01-01", end="2019-01-07")
    assert empty["lines"] == [] and empty["without_pieces"] == []
    assert "error" in call("energy", FACTORY, start="2026-01-07", end="2026-01-01")
    # a compliance officer may read energy but not production: say so, never show lines as if they made nothing
    week = {"start": (datetime.now(ZoneInfo("Asia/Dhaka")).date() - timedelta(days=7)).isoformat(),
            "end": (datetime.now(ZoneInfo("Asia/Dhaka")).date() - timedelta(days=1)).isoformat()}
    uid = USERS["merch"][0]
    conn.execute("update public.factory_members set role = 'compliance_officer' where user_id = %s and factory_id = %s", (uid, FACTORY))
    limited = call("merch", FACTORY, **week)
    assert limited["lines"] == [] and limited["without_pieces"] and "not visible" not in limited["note"]
    assert limited["note"].startswith("No production records")
    conn.rollback()
    # factory B's admin gets nothing of factory A, even when naming its id
    other = call("admin_b", FACTORY, start="2020-01-01", end="2030-01-01")
    assert other["lines"] == [] and other["without_pieces"] == []


def test_question_without_support_returns_not_found(client, user_headers, monkeypatch):
    use_model(monkeypatch, lambda m: AIMessage("Buyers usually require a 42% cut by 2030."))   # uncited guess
    _, events = ask(client, user_headers, "What does the Higg Index require for chemical inventories?")
    d = done(events)
    assert d["not_found"] is True and d["text"].startswith("Not found in your documents")
    assert d["citations"] == []

    use_model(monkeypatch, lambda m: AIMessage("NOT_FOUND"))
    _, events = ask(client, user_headers, "আমাদের ক্রেতার রাসায়নিক নীতিমালা কী?")
    d = done(events)
    assert d["not_found"] is True and d["language"] == "bn" and d["text"].startswith("আপনার নথিতে পাওয়া যায়নি")


def test_numbers_must_come_from_sources(client, user_headers, monkeypatch):
    calls = {"n": 0}

    def script(messages):
        calls["n"] += 1
        if not any(isinstance(m, ToolMessage) for m in messages):
            return AIMessage("", tool_calls=[{"name": "get_recommendations", "id": "c1", "args": {"status": "open"}}])
        return AIMessage("You could save 987654 kWh a year [T1].")      # not in the tool result

    use_model(monkeypatch, script)
    _, events = ask(client, user_headers, "How much can we save?")
    d = done(events)
    assert d["outcome"] == "unverified" and d["not_found"] is True and "987654" in d["unverified_numbers"]
    assert calls["n"] >= 3          # tool round, answer, one rewrite attempt


def test_document_answers_cite_passages(client, headers, user_headers, monkeypatch, fake_ai):
    text = ("GHG Protocol Corporate Standard. Scope 3 emissions are all indirect emissions in the value chain of the "
            "reporting company, including purchased goods, upstream transportation and use of sold products. "
            "Scope 3 has 15 categories.")
    r = client.post("/assistant/documents", headers=headers,
                    data={"title": "GHG Protocol Corporate Standard (excerpt)", "doc_type": "standard",
                          "source_url": "https://ghgprotocol.org/corporate-standard"},
                    files={"file": ("ghg.txt", text.encode(), "text/plain")})
    assert r.status_code == 201, r.text
    assert r.json()["chunks"] == 1 and r.json()["storage_path"].startswith("shared/")

    def script(params):
        # knowledge questions go to the standards_qa prompt (plan 3), not the tool agent
        content = params["messages"][0]["content"]
        assert "[D1] GHG Protocol Corporate Standard (excerpt)" in content
        return {"answer": "Scope 3 covers indirect emissions in the value chain, such as purchased goods and upstream "
                          "transportation [D1]. It has 15 categories [D1].", "citations": ["D1"], "found": True}

    use_model(monkeypatch, never_called)
    fake_ai.script = script
    _, events = ask(client, user_headers, "What does Scope 3 cover in the GHG Protocol value chain?", user="merch")
    sources = next(d for e, d in events if e == "sources")["passages"]
    assert sources and sources[0]["title"].startswith("GHG Protocol")
    d = done(events)
    assert d["outcome"] == "ok" and d["citations"][0]["type"] == "document"
    assert d["citations"][0]["source_url"] == "https://ghgprotocol.org/corporate-standard"


def test_factory_documents_and_data_stay_inside_the_factory(client, headers, user_headers, conn, monkeypatch):
    doc = {"title": "Buyer code: Example Brand", "doc_type": "buyer_code", "factory_id": FACTORY}
    file = {"file": ("code.txt", b"Example Brand requires suppliers to report kWh per piece every month.", "text/plain")}
    assert client.post("/assistant/documents", headers=user_headers("energy"), data=doc, files=file).status_code == 403
    assert client.post("/assistant/documents", headers=user_headers("admin_b"), data=doc, files=file).status_code == 403
    assert client.post("/assistant/documents", headers=user_headers("admin"), data={**doc, "factory_id": None} | {}, files=file,
                       ).status_code == 403            # users cannot add shared documents
    r = client.post("/assistant/documents", headers=user_headers("admin"), data=doc, files=file)
    assert r.status_code == 201, r.text

    # factory B's admin cannot ask about factory A, and A's buyer code never reaches B's search
    use_model(monkeypatch, lambda m: AIMessage("NOT_FOUND"))
    r, _ = ask(client, user_headers, "What does Example Brand require?", user="admin_b")
    assert r.status_code == 404
    _, events = ask(client, user_headers, "What does Example Brand require about kWh per piece?", user="admin_b", factory=FACTORY_B)
    titles = [p["title"] for p in next(d for e, d in events if e == "sources")["passages"]]
    assert "Buyer code: Example Brand" not in titles
    _, events = ask(client, user_headers, "What does Example Brand require about kWh per piece?", user="energy")
    titles = [p["title"] for p in next(d for e, d in events if e == "sources")["passages"]]
    assert "Buyer code: Example Brand" in titles

    # tools run as the user: B's admin asking about B sees none of A's emissions
    def script(messages):
        if not any(isinstance(m, ToolMessage) for m in messages):
            return AIMessage("", tool_calls=[{"name": "get_emissions", "id": "c1", "args": {"start": "2020-01-01", "end": "2030-01-01"}}])
        assert tool_result(messages)["total_kg_co2e"] is None
        return AIMessage("NOT_FOUND")

    use_model(monkeypatch, script)
    _, events = ask(client, user_headers, "Total emissions?", user="admin_b", factory=FACTORY_B)
    assert done(events)["not_found"] is True


def test_threads_are_saved_and_private(client, user_headers, conn, monkeypatch):
    use_model(monkeypatch, lambda m: AIMessage("NOT_FOUND"))
    _, events = ask(client, user_headers, "First question about tariffs")
    thread = done(events)["thread_id"]
    seen = {}

    def script(messages):
        seen["texts"] = [m.content for m in messages]
        return AIMessage("NOT_FOUND")

    use_model(monkeypatch, script)
    _, events = ask(client, user_headers, "And a follow-up?", thread_id=thread)
    assert done(events)["thread_id"] == thread
    assert "First question about tariffs" in seen["texts"]      # history goes back to the model
    n = conn.execute("select count(*) as n from public.assistant_messages where thread_id = %s", (thread,)).fetchone()["n"]
    assert n == 4
    r, _ = ask(client, user_headers, "Hijack?", user="admin", thread_id=thread)
    assert r.status_code == 404                                  # another user's thread


def test_auth_and_configuration(client, headers, user_headers):
    body = {"factory_id": FACTORY, "question": "Hello there"}
    assert client.post("/assistant/ask", json=body, headers=headers).status_code == 401           # no user token
    bad = {**headers, "Authorization": "Bearer not-a-jwt"}
    assert client.post("/assistant/ask", json=body, headers=bad).status_code == 401
    r = client.post("/assistant/ask", json=body, headers=user_headers("energy"))
    assert r.status_code == 503 and "ANTHROPIC_API_KEY" in r.json()["error"]["message"]          # no key in tests


@pytest.mark.parametrize("answer,context,bad", [
    ("Emissions were 12,345.68 kg [T1].", '{"total_kg_co2e": 12345.678}', []),
    ("That is 12.3 t [T1].", '{"total_kg_co2e": 12345.678}', []),
    ("Metered share was 99.9% [T1].", '{"metered_share": 0.9992}', []),
    ("Scope 3 has 15 categories [D1].", "Scope 3 has 15 categories.", []),
    ("We used ৩,১৬৬ kWh [T1].", '{"kwh": 3166.03}', []),
    ("Savings of 5,000 BDT [T1].", '{"saving_bdt": 1200}', ["5,000"]),
])
def test_number_check(answer, context, bad):
    assert agent.unverified_numbers(answer, context) == bad
