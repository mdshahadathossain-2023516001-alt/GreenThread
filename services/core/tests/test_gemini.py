"""Gemini as the AI provider (LLM_PROVIDER=gemini, EMBEDDINGS_PROVIDER=gemini): model
routing, prices from ai_model_prices, multimodal bill extraction with the JSON
schema, the one retry, refusals, the budget guard, the result cache, the Gemini
Batch API, embeddings at 1,536 dimensions and search within one embedding model.
All offline: the client is tests/fake_gemini.py and creating a real client fails."""
from __future__ import annotations

import importlib.util
import math
import time
import uuid

import pytest
from google.genai import errors
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from app.ai import batch, client as ai, models, passport_text, prompts, schemas
from app.assistant import agent, store
from app.ingestion import bills

from .conftest import FACTORY, ROOT
from .fake_gemini import response, usage
from .test_ai import bill_reply, good_text, new_bill, passport, usage_rows  # noqa: F401 - passport is a fixture
from .test_assistant import ask, done, use_model
from .test_kb_sections import index, never_called, no_ai_call, scope2_doc  # noqa: F401 - scope2_doc is a fixture

PDF = b"%PDF-1.4 gemini bill"


@pytest.fixture
def bill_llm(monkeypatch):
    monkeypatch.setenv("BILL_LLM", "on")


def bill_request(data=PDF, ctype="application/pdf"):
    return bills.request(data, ctype, "TITAS GAS ...")


def text_of(content) -> str:
    return "".join(p.text or "" for p in content.parts if not p.thought)


# ---------------------------------------------------------------------------
# Provider and routing
# ---------------------------------------------------------------------------
def test_gemini_is_the_default_and_routes_fast_and_strong_models(monkeypatch):
    for env in ("LLM_PROVIDER", "BILL_MODEL", "TOPIC_MODEL", "PASSPORT_MODEL", "STANDARDS_MODEL", "ASSISTANT_MODEL"):
        monkeypatch.delenv(env, raising=False)
    assert models.provider() == "gemini"
    assert models.model_for("bill_extraction") == models.model_for("topic") == "gemini-3.5-flash-lite"
    assert models.model_for("passport_writer") == models.model_for("standards_qa") == models.model_for("assistant") \
        == "gemini-4-hydrogen"
    monkeypatch.setenv("STANDARDS_MODEL", "gemini-4-neon")
    assert models.model_for("standards_qa") == "gemini-4-neon"
    monkeypatch.setenv("LLM_PROVIDER", "anthropic")
    assert models.model_for("bill_extraction") == "claude-haiku-5-5", "Claude stays available"
    monkeypatch.setenv("LLM_PROVIDER", "openai")
    with pytest.raises(models.UnknownProvider):
        models.provider()


def test_gemini_prices_come_from_the_table(conn):
    assert models.cost_usd("gemini-3.5-flash-lite", 1_000_000, 1_000_000, conn=conn) == pytest.approx(2.80)
    assert models.cost_usd("gemini-4-hydrogen", 1_000_000, 1_000_000, conn=conn) == pytest.approx(9.00)
    assert models.cost_usd("gemini-4-hydrogen", 0, 0, cache_read=1_000_000, conn=conn) == pytest.approx(0.075)
    assert models.cost_usd("gemini-3.5-flash-lite", 1_000_000, 1_000_000, batch=True, conn=conn) == pytest.approx(1.40)
    conn.execute("update public.ai_model_prices set input_per_mtok = 0.50 where model = 'gemini-3.5-flash-lite'")
    assert models.cost_usd("gemini-3.5-flash-lite", 1_000_000, 0, conn=conn) == pytest.approx(0.50), "a price change is an UPDATE"
    assert "gemini-3.5-flash-lite" not in models.PRICES, "Gemini prices are not in the code"
    assert models.cost_usd("gemini-9-unknown", 1_000_000, 0, conn=conn) == pytest.approx(4.0), "unknown: highest price"


# ---------------------------------------------------------------------------
# Structured calls on Gemini
# ---------------------------------------------------------------------------
def test_bill_is_sent_as_multimodal_input_with_the_json_schema(conn, fake_gemini):
    fake_gemini.script = lambda c: bill_reply()
    out = ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-shape")
    assert out.units == 3100
    call = fake_gemini.calls[0]
    assert call["model"] == "gemini-3.5-flash-lite"
    parts = call["contents"][0].parts
    assert call["contents"][0].role == "user"
    assert parts[0].inline_data.mime_type == "application/pdf" and parts[0].inline_data.data == PDF
    assert parts[-1].text.startswith("Extract the fields from this bill.")
    cfg = call["config"]
    assert cfg.response_mime_type == "application/json"
    assert cfg.response_json_schema == prompts.schema_file("bill_extraction")
    assert cfg.system_instruction.startswith("You read utility bills") and "<example 3: reb>" in cfg.system_instruction
    assert cfg.thinking_config.thinking_level.value == "LOW" and cfg.max_output_tokens == 2048 + 2048
    assert cfg.temperature is None

    fake_gemini.calls.clear()
    ai.structured_call(conn, bill_request(b"\x89PNG photo", "image/png"), factory_id=FACTORY)
    assert fake_gemini.calls[0]["contents"][0].parts[0].inline_data.mime_type == "image/png"


def test_reply_is_validated_and_retried_once_on_gemini(conn, fake_gemini):
    replies = [bill_reply(confidence=1.7), bill_reply()]
    fake_gemini.script = lambda c: replies.pop(0)
    out = ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-retry")
    assert out.units == 3100 and len(fake_gemini.calls) == 2
    turns = fake_gemini.calls[1]["contents"]
    assert [t.role for t in turns] == ["user", "model", "user"]
    assert any(p.thought for p in turns[1].parts), "the model's own turn is sent back unchanged"
    assert "confidence" in text_of(turns[2]), "the retry names the failed field"
    assert [r["outcome"] for r in usage_rows(conn, "g-retry")] == ["invalid_output", "ok"]

    fake_gemini.calls.clear()
    fake_gemini.script = lambda c: bill_reply(account_no_last4="12345678")
    with pytest.raises(ai.InvalidOutput):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-bad")
    assert len(fake_gemini.calls) == 2, "one retry only"


def test_refusals_and_cut_off_replies_on_gemini(conn, fake_gemini):
    fake_gemini.script = lambda c: response({}, finish="SAFETY")
    with pytest.raises(ai.Refused):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-safety")
    fake_gemini.script = lambda c: response({}, block_reason="PROHIBITED_CONTENT")
    with pytest.raises(ai.Refused):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-blocked")
    fake_gemini.script = lambda c: response('{"utility": "Tit', finish="MAX_TOKENS")
    with pytest.raises(ai.InvalidOutput):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-cut")
    assert [r["outcome"] for r in usage_rows(conn, "g-safety")] == ["refused"]
    assert [r["outcome"] for r in usage_rows(conn, "g-cut")] == ["invalid_output", "invalid_output"]


def test_gemini_usage_is_logged_with_cached_and_thinking_tokens(conn, fake_gemini):
    fake_gemini.script = lambda c: response(bill_reply(), u=usage(prompt=6000, out=300, thoughts=500, cached=4000))
    ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-cost")
    row = conn.execute("select * from public.ai_usage where ref = 'g-cost'").fetchone()
    assert (row["input_tokens"], row["output_tokens"], row["cache_read_tokens"]) == (2000, 800, 4000), \
        "input excludes cached tokens; output includes thinking tokens"
    assert float(row["cost_usd"]) == pytest.approx((2000 * 0.30 + 800 * 2.50 + 4000 * 0.03) / 1e6)
    assert row["model"] == "gemini-3.5-flash-lite" and row["request_id"].startswith("resp_")


def test_budget_guard_stops_gemini_calls(conn, fake_gemini):
    conn.execute("insert into public.ai_budgets (factory_id, monthly_limit_usd) values (%s, 0) "
                 "on conflict (factory_id) do update set monthly_limit_usd = 0", (FACTORY,))
    with pytest.raises(ai.BudgetExceeded):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-budget")
    assert fake_gemini.calls == []
    assert [r["outcome"] for r in usage_rows(conn, "g-budget")] == ["budget_blocked"]


def test_same_bill_twice_calls_gemini_once(conn, fake_gemini, bill_llm):
    fake_gemini.script = lambda c: bill_reply()
    data = b"%PDF-1.4 gemini titas october bill"
    first = bills.apply_to_bill(conn, new_bill(conn, data), data, "application/pdf")
    second = bills.apply_to_bill(conn, new_bill(conn, data), data, "application/pdf")
    assert first["method"] == "llm" and second["method"] == "cache" and len(fake_gemini.calls) == 1


def test_missing_key_and_no_real_client(monkeypatch, fake_gemini):
    ai.set_client(None, "gemini")
    with pytest.raises(ai.NotConfigured, match="GEMINI_API_KEY"):
        ai.get_client("gemini")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    with pytest.raises(ai.NotConfigured, match="must not create a real Gemini client"):
        ai.get_client("gemini")


# ---------------------------------------------------------------------------
# Monthly batch on the Gemini Batch API
# ---------------------------------------------------------------------------
def queue_bills(conn, n=3) -> list[str]:
    conn.execute("update public.bills set extraction_status = 'done' where extraction_status in ('queued', 'batched')")
    ids = []
    for i in range(n):
        data = f"%PDF-1.4 gemini batch bill {i} {uuid.uuid4().hex}".encode()
        bid = new_bill(conn, data)
        assert bills.apply_to_bill(conn, bid, data, "application/pdf", defer=True)["extraction_status"] == "queued"
        ids.append(bid)
    return ids


def test_monthly_batch_on_gemini(conn, fake_gemini, bill_llm):
    ids = queue_bills(conn)
    out = batch.submit_bills(conn)
    assert out["submitted"] == 3 and fake_gemini.calls == []
    name, job = next(iter(fake_gemini.batches.created.items()))
    assert job["model"] == "gemini-3.5-flash-lite"
    keys = [r.metadata["key"] for r in job["src"]]
    assert sorted(keys) == sorted(ids) and len(set(keys)) == 3, "each request carries its bill id"
    r0 = job["src"][0]
    assert r0.config.response_json_schema == prompts.schema_file("bill_extraction")
    assert r0.contents[0].parts[0].inline_data.mime_type == "application/pdf"
    row = conn.execute("select provider, model, provider_batch_id from public.ai_batches where id = %s",
                       (out["batch_id"],)).fetchone()
    assert row == {"provider": "gemini", "model": "gemini-3.5-flash-lite", "provider_batch_id": name}

    assert batch.collect(conn)["batches"] == 0, "still pending"

    results = {ids[0]: ("succeeded", bill_reply(period_start="2024-01-01", period_end="2024-01-31")),
               ids[1]: ("succeeded", bill_reply(units=-5)), ids[2]: ("errored", None)}
    fake_gemini.batch_script = lambda r: results[r.metadata["key"]]
    fake_gemini.script = lambda c: bill_reply(units=2900, period_start="2024-02-01", period_end="2024-02-29")
    fake_gemini.batches.state[name] = "JOB_STATE_SUCCEEDED"
    got = batch.collect(conn)
    assert got == {"batches": 1, "review": 2, "requeued": 1, "fallback": 0}
    rows = {r["id"]: r for r in conn.execute("select id::text as id, extraction_status, quantity::float as q, "
                                             "extracted ->> 'method' as method from public.bills where id = any(%s::uuid[])",
                                             (ids,)).fetchall()}
    assert rows[ids[0]]["method"] == "llm_batch" and rows[ids[0]]["q"] == 3100
    assert rows[ids[1]]["method"] == "llm" and rows[ids[1]]["q"] == 2900, "invalid batch reply retried once directly"
    assert rows[ids[2]]["extraction_status"] == "queued", "errored requests go back to the queue"
    u = usage_rows(conn, ids[0])
    assert u[0]["batch"] and u[0]["cost"] == pytest.approx((1000 * 0.15 + 200 * 1.25) / 1e6), "Batch price from the table"


def test_gemini_batch_results_without_keys_match_by_position_and_expired_jobs_requeue(conn, fake_gemini, bill_llm):
    ids = queue_bills(conn, 2)
    batch.submit_bills(conn)
    name = next(iter(fake_gemini.batches.created))
    fake_gemini.drop_batch_keys = True
    fake_gemini.batch_script = lambda r: ("succeeded", bill_reply(units=100 + len(r.contents[0].parts[0].inline_data.data),
                                                                  period_start="2024-03-01", period_end="2024-03-31"))
    fake_gemini.batches.state[name] = "JOB_STATE_SUCCEEDED"
    got = batch.collect(conn)
    assert got["batches"] == 1 and got["review"] == 2 and got["requeued"] == 0
    q = {r["id"]: r["q"] for r in conn.execute("select id::text as id, quantity::float as q from public.bills "
                                               "where id = any(%s::uuid[])", (ids,)).fetchall()}
    sizes = {i: 100 + len(f"%PDF-1.4 gemini batch bill {n} ".encode()) + 32 for n, i in enumerate(ids)}
    assert q == sizes, "each result went to the bill sent at its position"

    ids = queue_bills(conn, 2)
    batch.submit_bills(conn)
    name = list(fake_gemini.batches.created)[-1]
    fake_gemini.batches.state[name] = "JOB_STATE_EXPIRED"
    assert batch.collect(conn)["requeued"] == 2


def test_gemini_batch_refused_falls_back_to_one_by_one_with_the_budget_guard(conn, fake_gemini, bill_llm):
    ids = queue_bills(conn, 2)
    fake_gemini.batches.fail_create = errors.ClientError(400, {"error": {"code": 400, "message": "Batch API is not available",
                                                                       "status": "FAILED_PRECONDITION"}})
    months = iter([("2024-05-01", "2024-05-31"), ("2024-06-01", "2024-06-30")])
    fake_gemini.script = lambda c: bill_reply(**dict(zip(("period_start", "period_end"), next(months))))
    out = batch.submit_bills(conn)
    assert out["submitted"] == 0 and out["one_by_one"] == 2 and len(fake_gemini.calls) == 2
    rows = conn.execute("select extraction_status, extracted ->> 'method' as method from public.bills "
                        "where id = any(%s::uuid[])", (ids,)).fetchall()
    assert all(r["extraction_status"] == "done" and r["method"] == "llm" for r in rows)
    assert conn.execute("select count(*) as n from public.ai_batches where provider = 'gemini' and provider_batch_id "
                        "like 'batches/%%' and id in (select batch_id from public.bills where id = any(%s::uuid[]))",
                        (ids,)).fetchone()["n"] == 0


# ---------------------------------------------------------------------------
# Standards answers through Gemini
# ---------------------------------------------------------------------------
def test_standards_answer_on_gemini_keeps_citations_and_not_found(client, user_headers, scope2_doc, monkeypatch,
                                                                 fake_gemini):
    title, _ = scope2_doc

    def script(call):
        assert call["model"] == "gemini-4-hydrogen"
        assert f"[D1] {title} > 6." in text_of(call["contents"][0])
        return {"answer": "The market-based method uses contractual instruments such as renewable energy certificates [D1].",
                "citations": ["D1"], "found": True}

    use_model(monkeypatch, never_called)
    fake_gemini.script = script
    _, events = ask(client, user_headers, "Which instruments does the Scope 2 market-based method use?")
    d = done(events)
    assert d["outcome"] == "ok" and d["citations"][0]["source"] == "GHG Protocol"

    fake_gemini.calls.clear()
    fake_gemini.script = no_ai_call
    _, events = ask(client, user_headers, "What does the PEFCR for apparel say about allocation of dyeing energy?")
    d = done(events)
    assert d["outcome"] == "not_found_kb" and d["text"].startswith("Not found in the knowledge base")
    assert fake_gemini.calls == [], "no passage, no model call"


def test_assistant_chat_model_needs_the_gemini_key(monkeypatch, fake_gemini):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    with pytest.raises(store.NotConfigured, match="GEMINI_API_KEY"):
        agent.get_chat_model()
    assert not ai.configured()
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    assert ai.configured()
    import langchain_google_genai

    built = {}
    monkeypatch.setattr(langchain_google_genai, "ChatGoogleGenerativeAI", lambda **kw: built.update(kw) or "chat-model")
    assert agent.get_chat_model() == "chat-model"
    assert built["model"] == "gemini-4-hydrogen" and built["google_api_key"] == "test-key-not-real"
    assert built["max_output_tokens"] > 4096, "room for thinking tokens"


# ---------------------------------------------------------------------------
# Embeddings
# ---------------------------------------------------------------------------
def test_gemini_embeddings_at_1536_dimensions(monkeypatch, fake_gemini):
    monkeypatch.setenv("EMBEDDINGS_PROVIDER", "gemini")
    monkeypatch.delenv("EMBEDDING_MODEL", raising=False)
    emb = store.get_embeddings()
    assert store.spec_of(emb) == ("gemini/gemini-embedding-2", 1536)
    vecs = emb.embed_documents(["Scope 2 market-based method", "Renewable energy certificates"])
    calls = fake_gemini.embed_calls
    assert len(calls) == 2 and all(isinstance(c["contents"], str) for c in calls), "one text per call"
    assert {c["contents"].split(" | ")[0] for c in calls} == {"title: none"}
    assert all(c["config"].output_dimensionality == 1536 and c["config"].task_type is None for c in calls)
    assert all(len(v) == 1536 and math.isclose(math.sqrt(sum(x * x for x in v)), 1.0, rel_tol=1e-6) for v in vecs)
    fake_gemini.embed_calls.clear()
    emb.embed_query("Which instruments count?")
    assert fake_gemini.embed_calls[0]["contents"] == "task: question answering | query: Which instruments count?"

    fake_gemini.embed_calls.clear()
    old = store.get_embeddings("gemini-embedding-001")
    assert store.spec_of(old) == ("gemini/gemini-embedding-001", 1536)
    old.embed_documents(["a text", "another text"])
    c = fake_gemini.embed_calls[0]
    assert c["contents"] == ["a text", "another text"] and c["config"].task_type == "RETRIEVAL_DOCUMENT"

    with pytest.raises(store.NotConfigured):
        store.get_embeddings("text-embedding-3-small")             # an OpenAI model under the Gemini provider
    monkeypatch.setenv("EMBEDDINGS_PROVIDER", "openai")
    with pytest.raises(store.NotConfigured):
        store.get_embeddings("gemini-embedding-2")
    monkeypatch.setenv("EMBEDDINGS_PROVIDER", "gemini")
    ai.set_client(None, "gemini")
    with pytest.raises(store.NotConfigured, match="GEMINI_API_KEY"):
        store.get_embeddings()


def test_search_compares_only_chunks_of_the_query_model_and_reembed_switches(conn, monkeypatch, fake_gemini):
    monkeypatch.setenv("EMBEDDINGS_PROVIDER", "gemini")
    gem = store.get_embeddings()
    out = index(conn, f"Gemini doc {uuid.uuid4().hex[:6]}", "Scope 2 market-based method uses renewable energy certificates.",
                ["scope2"], emb=gem)
    labels = {r["embedding_model"] for r in conn.execute("select embedding_model from public.kb_chunks where document_id = %s",
                                                          (out["document_id"],)).fetchall()}
    assert labels == {"gemini/gemini-embedding-2"}
    q = "market-based method renewable energy certificates"

    def docs(emb):
        hits = store.PgVectorStore(conn, emb, factory_id=FACTORY).similarity_search_with_score(q, topics=["scope2"])
        return {d.metadata["document_id"] for d, _ in hits}

    other = store.HashingEmbeddings()                       # another 1,536-dimension model
    assert out["document_id"] in docs(gem)
    assert out["document_id"] not in docs(other), "vectors from another model are never compared"

    spec = importlib.util.spec_from_file_location("reembed_kb", ROOT / "scripts/reembed_kb.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.reembed(conn, other, dry_run=True) >= 1
    assert mod.reembed(conn, other) >= 1
    assert out["document_id"] in docs(other) and out["document_id"] not in docs(gem), "the switch moved the chunks"
    assert mod.reembed(conn, gem) >= 1 and out["document_id"] in docs(gem), "and back"
    conn.execute("delete from public.kb_documents where id = %s", (out["document_id"],))
    conn.commit()


def test_googles_reason_is_passed_through_and_bills_fall_back(conn, fake_gemini, bill_llm):
    """Seen live: a valid key whose project has no free tier and no billing gets 403."""
    refusal = errors.ClientError(403, {"error": {"code": 403, "status": "PERMISSION_DENIED", "message":
                                                 "The Gemini API free tier is not available for this project. To use "
                                                 "the Gemini API, please set up billing to upgrade to the paid tier."}})

    def script(call):
        raise refusal

    fake_gemini.script = script
    with pytest.raises(ai.NotConfigured, match="403 PERMISSION_DENIED: The Gemini API free tier is not available"):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-billing")
    data = b"%PDF-1.4 gemini billing bill"
    out = bills.apply_to_bill(conn, new_bill(conn, data), data, "application/pdf")
    assert out["method"] == "regex" and out["needs_review"], "without the model the bill goes to review"


def quota_error(per: str, delay: str):
    return errors.ClientError(429, {"error": {
        "code": 429, "status": "RESOURCE_EXHAUSTED",
        "message": f"You exceeded your current quota. Embed content requests {per} limit exceeded on Free Tier. "
                   f"Please retry in {delay}.",
        "details": [{"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [
                        {"quotaId": f"EmbedContentRequests{'PerMinute' if per == 'per minute' else 'PerDay'}PerUserPerProjectPerModel-FreeTier"}]},
                    {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": delay}]}})


def test_embedding_rate_limits_wait_per_minute_and_stop_on_daily_quota(monkeypatch, fake_gemini):
    """Seen live: indexing a long PDF hit the free tier's 100 embed requests per minute."""
    import time

    slept = []
    monkeypatch.setattr(time, "sleep", lambda s: slept.append(s))
    monkeypatch.setenv("EMBEDDINGS_PROVIDER", "gemini")
    emb = store.get_embeddings()
    fake_gemini.embed_errors = [quota_error("per minute", "59.44s")]
    v = emb.embed_documents(["market-based method"])[0]
    assert len(v) == 1536 and slept == [pytest.approx(59.44)], "waits as long as Google asks, then succeeds"

    fake_gemini.embed_errors = [quota_error("per day", "3600s")]
    with pytest.raises(store.QuotaExceeded, match="daily limit .*PerDay"):
        emb.embed_documents(["market-based method"])

    # a question has a person waiting for it: it does not sit out the minute
    slept.clear()
    fake_gemini.embed_errors = [quota_error("per minute", "59.44s")]
    with pytest.raises(store.QuotaExceeded, match="per-minute limit"):
        emb.embed_query("market-based method")
    assert slept == []


def test_embedding_calls_are_paced(monkeypatch):
    import time

    slept = []
    clock = [1000.0]
    monkeypatch.setattr(time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(time, "sleep", lambda s: slept.append(round(s, 3)))
    pacer = store._Pacer(600)                    # 600 per minute: one every 0.1 s
    for _ in range(3):
        pacer.wait()
    assert slept == [0.1, 0.2], "calls in the same instant are spread out"
    assert store._Pacer(0).gap == 0, "0 turns pacing off"


def test_embedding_cache_resumes_after_a_quota_stop(tmp_path, fake_gemini):
    """A document larger than a day's quota finishes over several runs: passages embedded
    before the stop are cached and not sent again."""
    cache = tmp_path / "embed-cache.jsonl"
    texts = [f"Scope 2 passage number {i} about market-based instruments" for i in range(6)]
    real = fake_gemini.models.embed_content
    calls = []

    def limited(**kw):
        calls.append(kw["contents"])
        if len(calls) > 4:
            raise quota_error("per day", "3600s")
        return real(**kw)

    fake_gemini.models.embed_content = limited
    emb = store.GeminiEmbeddings(fake_gemini, workers=1, rpm=0, cache_file=str(cache))
    with pytest.raises(store.QuotaExceeded, match=r"daily limit .*PerDay.*retry in 3600s"):
        emb.embed_documents(texts)
    assert len(cache.read_text().splitlines()) == 4, "the 4 passages embedded before the stop are kept"

    calls.clear()
    fake_gemini.models.embed_content = real
    again = store.GeminiEmbeddings(fake_gemini, workers=1, rpm=0, cache_file=str(cache))     # a new run
    sent = []
    fake_gemini.models.embed_content = lambda **kw: sent.append(kw["contents"]) or real(**kw)
    vecs = again.embed_documents(texts)
    assert len(sent) == 2 and len(vecs) == 6, "only the 2 missing passages are sent"
    assert len(again.embed_documents(texts)) == 6 and len(sent) == 2, "a third run sends nothing"
    fake_gemini.models.embed_content = real
    fresh = store.GeminiEmbeddings(fake_gemini, workers=1, rpm=0).embed_documents(texts)
    assert all(math.isclose(a, b, rel_tol=1e-5, abs_tol=1e-6) for u, w in zip(vecs, fresh) for a, b in zip(u, w)), \
        "cached vectors match freshly embedded ones"


# ---------------------------------------------------------------------------
# A slow or overloaded model: the fallback answers, or the person is told quickly
# ---------------------------------------------------------------------------
class SlowChat(BaseChatModel):
    """A chat model whose calls raise `error`, or answer with `script`."""

    error: object = None
    script: object = None
    seen: list = []

    @property
    def _llm_type(self) -> str:
        return "slow"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.seen.append((messages, kwargs))
        if self.error is not None:
            raise self.error
        return ChatResult(generations=[ChatGeneration(message=self.script(messages))])


def timed_out():
    import httpx2

    return httpx2.ReadTimeout("The read operation timed out")


def overloaded():
    return errors.ServerError(503, {"error": {"code": 503, "status": "UNAVAILABLE", "message": "The model is overloaded."}})


def last_usage(conn, task, n):
    rows = conn.execute("select model, outcome from public.ai_usage where task = %s order by created_at desc, id limit 50",
                        (task,)).fetchall()
    return rows[:n]


@pytest.mark.parametrize("error", [timed_out, overloaded])
def test_assistant_moves_to_the_other_model_when_the_first_is_busy(client, user_headers, conn, monkeypatch, fake_gemini, error):
    conn.execute("delete from public.ai_usage where task = 'assistant'")
    conn.commit()

    def tool_then_fail(messages):
        if not any(isinstance(m, ToolMessage) for m in messages):
            return AIMessage("", tool_calls=[{"name": "get_recommendations", "id": "c1", "args": {"status": "open"}}],
                             usage_metadata={"input_tokens": 5, "output_tokens": 5, "total_tokens": 10})
        raise error()

    def works(messages):
        if not any(isinstance(m, ToolMessage) for m in messages):
            return AIMessage("", tool_calls=[{"name": "get_schedule", "id": "c9", "args": {"day": "2020-01-01"}}],
                             usage_metadata={"input_tokens": 7, "output_tokens": 7, "total_tokens": 14})
        return AIMessage("There is no plan for that day [T1].",
                         usage_metadata={"input_tokens": 7, "output_tokens": 7, "total_tokens": 14})

    first, second = SlowChat(script=tool_then_fail, seen=[]), SlowChat(script=works, seen=[])
    monkeypatch.setattr(agent, "get_chat_model", lambda name=None: second if name == "gemini-3.5-flash-lite" else first)
    _, events = ask(client, user_headers, "What is our plan for today?")
    d = done(events)
    assert d["outcome"] == "ok" and [t["tool"] for t in d["tool_calls"]] == ["get_schedule"], "it starts over: labels fit the answer"
    assert len(second.seen[0][0]) == 2, "the second model gets the question, not the first model's tool calls"
    assert all(0 < kw["timeout"] <= agent.CALL_S for _, kw in first.seen + second.seen)
    used = {(r["model"], r["outcome"]) for r in last_usage(conn, "assistant", 5)}
    assert used == {("gemini-4-hydrogen", "ok"), ("gemini-4-hydrogen", "error"), ("gemini-3.5-flash-lite", "ok")}


def test_assistant_says_it_is_busy_when_no_model_answers(client, user_headers, monkeypatch, fake_gemini):
    monkeypatch.setattr(agent, "get_chat_model", lambda name=None: SlowChat(error=timed_out(), seen=[]))
    _, events = ask(client, user_headers, "How much did we emit last week?")
    assert events[-1] == ("error", {"code": "ai_busy", "message": "The AI service is busy. Please try again."})


def test_assistant_never_starts_a_call_it_has_no_time_for(client, user_headers, monkeypatch, fake_gemini):
    chat = SlowChat(script=lambda m: AIMessage("NOT_FOUND"), seen=[])
    monkeypatch.setattr(agent, "get_chat_model", lambda name=None: chat)
    monkeypatch.setattr(agent, "ANSWER_S", 1.0)
    _, events = ask(client, user_headers, "How much did we emit last week?")
    assert events[-1][1]["code"] == "ai_busy" and chat.seen == []
    # 150 s for the answer, plus nothing that can outlast it, stays inside the web app's 180 s
    assert ai.time_for_call(40, time.monotonic() + 12) <= 12 and ai.time_for_call(40, None) == 40


def test_waiting_requests_fall_back_and_bills_do_not(conn, fake_gemini):
    def script(call):
        if call["model"] == "gemini-4-hydrogen":
            raise timed_out()
        return {"answer": "Yes [D1].", "citations": ["D1"], "found": True}

    fake_gemini.script = script
    req = ai.Request(task="standards_qa", system=ai.system_blocks("You answer"), content="q", schema=schemas.StandardsAnswer,
                     timeout=40, deadline=time.monotonic() + 100)
    assert ai.structured_call(conn, req, factory_id=FACTORY, ref="g-fall").found is True
    assert [c["model"] for c in fake_gemini.calls] == ["gemini-4-hydrogen", "gemini-3.5-flash-lite"]
    assert fake_gemini.calls[0]["config"].http_options.timeout == 40_000
    assert fake_gemini.calls[0]["config"].http_options.retry_options.attempts == 1

    fake_gemini.calls.clear()

    def bill_fails(call):
        raise timed_out()

    fake_gemini.script = bill_fails
    with pytest.raises(ai.Busy):
        ai.structured_call(conn, bill_request(), factory_id=FACTORY, ref="g-slow-bill")
    assert len(fake_gemini.calls) == 1 and fake_gemini.calls[0]["config"].http_options is None, "bills keep the long limit"


@pytest.mark.parametrize("error", [timed_out, overloaded])
def test_passport_text_moves_to_the_other_model_when_the_first_is_busy(conn, fake_gemini, passport, error):  # noqa: F811
    def script(call):
        if call["model"] == "gemini-4-hydrogen":
            raise error()
        return good_text(passport["payload"])

    fake_gemini.script = script
    out = passport_text.generate(conn, passport["id"], None)
    assert out["status"] == "verified" and out["attempts"] == 1
    assert [c["model"] for c in fake_gemini.calls] == ["gemini-4-hydrogen", "gemini-3.5-flash-lite"]
    assert all(0 < c["config"].http_options.timeout <= passport_text.CALL_S * 1000 for c in fake_gemini.calls)
    row = conn.execute("select model from public.passport_texts where id = %s", (out["id"],)).fetchone()
    assert row["model"] == "gemini-3.5-flash-lite", "the text names the model that wrote it"


def test_passport_text_from_the_other_model_is_checked_too(conn, fake_gemini, passport):  # noqa: F811
    def script(call):
        if call["model"] == "gemini-4-hydrogen":
            raise overloaded()
        return good_text(passport["payload"]) | {"summary_en": "This order emitted 987654.3 kg CO2e, which is very low."}

    fake_gemini.script = script
    out = passport_text.generate(conn, passport["id"], None)
    assert out["status"] == "rejected" and "summary_en" not in out


def test_passport_text_ends_before_the_web_app_gives_up(conn, fake_gemini, monkeypatch, passport):  # noqa: F811
    def fails(call):
        raise overloaded()

    fake_gemini.script = fails
    with pytest.raises(ai.Busy):
        passport_text.generate(conn, passport["id"], None)
    assert len(fake_gemini.calls) == 2, "each model is asked once"
    monkeypatch.setattr(passport_text, "TEXT_S", 1.0)
    fake_gemini.calls.clear()
    with pytest.raises(ai.Busy):
        passport_text.generate(conn, passport["id"], None)
    assert fake_gemini.calls == [], "no call is started without time for it"
    # the web app waits 240 s (apps/web/app/api/v1/passports/[id]/text/route.ts)
    monkeypatch.undo()
    assert passport_text.CALL_S * 3 < passport_text.TEXT_S < 240


def test_document_search_does_not_sit_out_a_quota(client, user_headers, monkeypatch, fake_gemini):
    monkeypatch.setenv("EMBEDDINGS_PROVIDER", "gemini")
    slow = errors.ClientError(429, {"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "Please retry in 45s."}})
    slept = []
    monkeypatch.setattr(time, "sleep", slept.append)
    fake_gemini.embed_errors = [slow]
    monkeypatch.setattr(agent, "get_chat_model", lambda name=None: SlowChat(script=lambda m: AIMessage("NOT_FOUND"), seen=[]))
    _, events = ask(client, user_headers, "How much did we emit last week?")
    assert events[-1][0] == "done", "a question about the factory's data does not need the documents"
    fake_gemini.embed_errors = [slow]
    _, events = ask(client, user_headers, "What does the Scope 2 market-based method use?")
    assert events[-1][1]["code"] == "ai_busy" and sum(slept) < 10
