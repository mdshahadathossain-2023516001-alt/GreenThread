"""Knowledge base by section (plan 3): section chunking, topic tags, top-4 retrieval
within a topic, the 0.75 threshold and "not found in the knowledge base", citations
with source/year/section path, reference tables from the database, BGE-M3 column
and re-embedding. Offline: hashing embeddings, scripted chat model."""
from __future__ import annotations

import dataclasses
import importlib.util
import uuid
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage

from app.assistant import agent, reference, store, topics
from app.config import get_settings

from .conftest import FACTORY, ROOT
from .test_assistant import ask, done, use_model


def threshold(monkeypatch, value: float, topic: float | None = None):
    s = dataclasses.replace(get_settings(), retrieval_min_similarity=value,
                            retrieval_min_similarity_topic=value if topic is None else topic)
    monkeypatch.setattr(agent, "get_settings", lambda: s)


def never_called(messages):
    raise AssertionError("the model must not be called")


def no_ai_call(params):
    raise AssertionError("no AI call expected")


GUIDE = """Scope 2 Guidance
1 Introduction
This guidance explains how companies account for emissions from purchased electricity.

6 Calculating Emissions
Companies calculate scope 2 emissions with both methods.

6.1 Identify GHG emissions sources
Identify all purchased electricity, steam, heat and cooling consumed by the reporting company.

6.10 Location-based emission factors
""" + ("A location-based method reflects the average emissions intensity of grids on which energy consumption "
       "occurs, using mostly grid-average emission factor data. ") * 20 + """
CHAPTER I
General provisions
Article 5
Ecodesign requirements
The Commission shall set ecodesign requirements by delegated acts, including digital product passport rules.
"""


# ---------------------------------------------------------------------------
# Section chunking
# ---------------------------------------------------------------------------
def test_split_by_section_keeps_the_path_on_every_piece():
    chunks = store.split_sections([store.Document(page_content=GUIDE, metadata={"page": 3})], root="Scope 2 Guidance")
    paths = [c.metadata["section_path"] for c in chunks]
    long = [c for c in chunks if c.metadata["section_title"] == "6.10 Location-based emission factors"]
    assert len(long) >= 2 and all(len(c.page_content) <= store.CHUNK_SIZE + store.MIN_SECTION for c in long), \
        "long sections are split"
    assert long[0].page_content.startswith("6.10 Location-based emission factors\nA location-based"), "heading kept with text"
    assert all(c.metadata["section_path"] == "Scope 2 Guidance > 6 Calculating Emissions > 6.10 Location-based emission factors"
               for c in long)
    assert long[0].page_content[-100:] in long[1].page_content or long[1].page_content[:80] in long[0].page_content, \
        "pieces overlap"
    assert "Scope 2 Guidance > 6 Calculating Emissions > 6.1 Identify GHG emissions sources" in paths
    art = next(c for c in chunks if "delegated acts" in c.page_content)
    assert art.metadata["section_path"] == "Scope 2 Guidance > CHAPTER I > Article 5 Ecodesign requirements"
    assert all(c.metadata.get("page") == 3 for c in chunks)


def test_running_headers_and_contents_pages_are_not_sections():
    toc = "Contents\n" + "\n".join(f"{i}.{j} Heading number {i}{j} {10 + i}" for i in range(1, 4) for j in range(1, 4))
    names = ["Introduction", "Business goals", "Accounting principles", "Methods", "Boundaries", "Calculating"]
    pages = [toc] + [f"{40 + i}  Scope 2 Guidance\n{i + 1} {name}\n" + f"Text about {name.lower()}. " * 30
                     for i, name in enumerate(names)]
    docs = [store.Document(page_content=t, metadata={"page": n + 1}) for n, t in enumerate(pages)]
    paths = {c.metadata["section_path"] for c in store.split_sections(docs, root="G")}
    assert not any("Scope 2 Guidance" in (p or "") for p in paths), "page header removed"
    assert not any("Heading number" in (p or "") for p in paths), "contents page ignored"
    assert "G > 3 Accounting principles" in paths


def test_pdf_outline_drives_sections(monkeypatch):
    docs = [store.Document(page_content="Intro\nSome intro text that is long enough. " * 8, metadata={"page": 1, "headings": []}),
            store.Document(page_content="Preamble words. Scope 2 accounting\nMarket method text. " * 8,
                           metadata={"page": 2, "headings": [(1, "Scope 2 accounting")]})]
    chunks = store.split_sections(docs, root="Std")
    assert chunks[-1].metadata["section_path"] == "Std > Scope 2 accounting" and chunks[-1].metadata["page"] == 2


def test_html_headings_become_sections():
    text = store.html_text("<h1>Textiles strategy</h1><p>" + "Intro words. " * 30 + "</p><h2>Digital product passport</h2>"
                           "<p>" + "The DPP will give information. " * 10 + "</p>")
    chunks = store.split_sections([store.Document(page_content=text, metadata={})], root="EU")
    assert chunks[-1].metadata["section_path"] == "EU > Textiles strategy > Digital product passport"


# ---------------------------------------------------------------------------
# Topics
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("question,expected", [
    ("What grid factor should we use?", ["electricity_factor"]),
    ("How is the electricity factor for Bangladesh set?", ["electricity_factor"]),
    ("What are the Scope 2 market-based rules?", ["scope2"]),
    ("What does the PEFCR say about allocation?", ["pef", "allocation"]),
    ("When does the digital product passport apply under ESPR?", ["dpp", "regulation"]),
    ("BERC peak tariff?", ["tariff"]),
    ("গ্রিডের নির্গমন গুণক কত?", ["electricity_factor", "fuel_factor"]),
    ("Is this perfect?", []),                               # "pef" only as a word
])
def test_keyword_topics(question, expected):
    assert topics.keyword_topics(question) == expected


def test_model_fallback_only_for_knowledge_questions():
    calls = []

    def fallback(q):
        calls.append(q)
        return ["iso14064"]

    assert topics.classify_question("Scope 3 categories?", fallback) == (["scope3"], "keywords")
    assert topics.classify_question("How much did we use last week?", fallback) == ([], "none")
    assert topics.classify_question("Which verification body is accredited?", fallback) == (["iso14064"], "model")
    assert calls == ["Which verification body is accredited?"]
    assert topics.classify_question("Which verification body?", lambda q: 1 / 0) == ([], "none")


def test_chunk_topics_narrow_the_document_tags():
    doc = ["scope1", "scope2", "scope3"]
    assert topics.chunk_topics("Scope 2 market-based method", doc) == ["scope2"]
    assert topics.chunk_topics("General introduction", doc) == doc
    assert topics.chunk_topics("Suppliers must report kWh", None, "buyer_code") == ["buyer_requirements"]


# ---------------------------------------------------------------------------
# Retrieval: topic filter, top 4, threshold, citations
# ---------------------------------------------------------------------------
def index(conn, title, text, topic_list, doc_type="standard", source="GHG Protocol", year=2015, emb=None):
    out = store.index_document(conn, factory_id=None, title=title, doc_type=doc_type, language="en", source_url=None,
                               docs=[store.Document(page_content=text, metadata={})], storage_path=None, uploaded_by=None,
                               topics=topic_list, source=source, year=year, embeddings=emb)
    conn.commit()
    return out


@pytest.fixture
def scope2_doc(conn):
    title = f"Scope 2 Guidance test {uuid.uuid4().hex[:6]}"
    sections = "\n\n".join(f"6.{i} Market-based method part {i}\n" + f"The market-based method uses contractual instruments "
                           f"such as renewable energy certificates, rule {i}. " * 3 for i in range(1, 8))
    out = index(conn, title, sections, ["scope2"])
    yield title, out
    conn.execute("delete from public.kb_documents where id = %s", (out["document_id"],))
    conn.commit()


def test_search_within_topic_returns_at_most_four(conn, scope2_doc):
    title, out = scope2_doc
    assert out["chunks"] >= 7 and out["sections"] >= 7
    s = store.PgVectorStore(conn, store.get_embeddings(), factory_id=FACTORY)
    hits = s.similarity_search_with_score("market-based method renewable energy certificates", k=10, topics=["scope2"])
    assert len(hits) == 4
    assert all("scope2" in d.metadata["topic"] for d, _ in hits)
    assert s.similarity_search_with_score("market-based method", topics=["tariff"]) == [] or all(
        "tariff" in d.metadata["topic"] for d, _ in s.similarity_search_with_score("market-based method", topics=["tariff"]))
    row = conn.execute("select section_path, source, year, topic, embedding_model from public.kb_chunks "
                       "where document_id = %s order by chunk_index limit 1", (out["document_id"],)).fetchone()
    assert row["section_path"].startswith(title + " > 6.1") and row["source"] == "GHG Protocol" and row["year"] == 2015
    assert row["topic"] == ["scope2"] and row["embedding_model"] == "hashing/hash-1536"


def test_citations_carry_source_year_and_section(client, user_headers, scope2_doc, monkeypatch, fake_ai):
    title, _ = scope2_doc

    def script(params):
        content = params["messages"][0]["content"]
        assert f"[D1] {title} > 6." in content and "(GHG Protocol, 2015)" in content
        return {"answer": "The market-based method uses contractual instruments such as renewable energy certificates [D1].",
                "citations": ["D1"], "found": True}

    use_model(monkeypatch, never_called)
    fake_ai.script = script
    _, events = ask(client, user_headers, "Which instruments does the Scope 2 market-based method use?")
    sources = next(d for e, d in events if e == "sources")
    assert sources["topics"] == ["scope2"] and len(sources["passages"]) <= 4
    d = done(events)
    assert d["outcome"] == "ok", d
    c = d["citations"][0]
    assert c["source"] == "GHG Protocol" and c["year"] == 2015 and c["section_path"].startswith(title + " > 6.")


def test_standards_question_without_matching_chunk_is_not_found(client, user_headers, monkeypatch, fake_ai):
    use_model(monkeypatch, never_called)
    fake_ai.script = no_ai_call
    _, events = ask(client, user_headers, "What does the PEFCR for apparel say about allocation of dyeing energy?")
    d = done(events)
    assert d["outcome"] == "not_found_kb" and d["not_found"] is True and d["citations"] == []
    assert d["text"].startswith("Not found in the knowledge base")
    _, events = ask(client, user_headers, "PEFCR অনুযায়ী বণ্টন কীভাবে হয়?")
    assert done(events)["text"].startswith("জ্ঞানভান্ডারে পাওয়া যায়নি")


def test_best_passage_below_threshold_is_not_found(client, user_headers, scope2_doc, monkeypatch, fake_ai):
    threshold(monkeypatch, 0.75)
    use_model(monkeypatch, never_called)
    _, events = ask(client, user_headers, "Does Scope 2 cover heat bought from a neighbouring plant?")
    assert done(events)["outcome"] == "not_found_kb"

    # the same question as the text clears 0.75 even with hashing embeddings
    title, _ = scope2_doc
    fake_ai.script = lambda p: {"answer": "Contractual instruments such as renewable energy certificates [D1].",
                                "citations": ["D1"], "found": True}
    _, events = ask(client, user_headers, "6.3 Market-based method part 3: the Scope 2 market-based method uses "
                                          "contractual instruments such as renewable energy certificates, rule 3. " * 3)
    d = done(events)
    assert d["outcome"] == "ok" and d["citations"][0]["similarity"] >= 0.75


def test_data_questions_still_reach_the_tools(client, user_headers, monkeypatch):
    # a topic word, no passage, but about our own data: the model and tools still answer
    use_model(monkeypatch, lambda m: AIMessage("NOT_FOUND"))
    _, events = ask(client, user_headers, "What was our grid electricity use last week?")
    d = done(events)
    assert d["outcome"] == "not_found" and d["text"].startswith("Not found in your documents")


@pytest.mark.parametrize("question, tags, expected", [
    ("What does our buyer need for Scope 3 reporting?", ["scope3"], False),      # names a standard: documents
    ("What must our digital product passport contain?", ["dpp"], False),
    ("স্কোপ ৩ রিপোর্টিংয়ের জন্য আমাদের ক্রেতার কী লাগবে?", ["scope3"], False),
    ("What was our grid electricity use last week?", ["electricity_factor"], True),  # a period: our data
    ("How much natural gas did our boiler use?", ["fuel_factor"], True),            # not a standard topic
    ("What is our Scope 2 total for this order?", ["scope2"], True),               # "order": our data
    ("How much CO2e did we emit?", [], True),
    ("What is the market-based method?", ["scope2"], False),
])
def test_pronouns_alone_do_not_make_a_standards_question_a_data_question(question, tags, expected):
    assert topics_ok(question, tags)
    assert topics.is_data_question(question, tags) is expected


def topics_ok(question, expected_topics):
    found = topics.keyword_topics(question)
    return all(t in found for t in expected_topics)


def test_standards_question_with_our_is_answered_from_documents(client, user_headers, monkeypatch, fake_ai):
    # "our" no longer sends a Scope 3 question to the data tools: with no Scope 3 passage
    # loaded it is "not found in the knowledge base", without calling the chat model
    use_model(monkeypatch, never_called)
    fake_ai.script = no_ai_call
    _, events = ask(client, user_headers, "What does our buyer need for Scope 3 reporting?")
    d = done(events)
    assert d["outcome"] == "not_found_kb" and d["tool_calls"] == []


def test_cut_off_is_lower_only_for_questions_that_name_a_standard(monkeypatch):
    threshold(monkeypatch, 0.75, topic=0.65)
    assert agent.min_similarity_for(["scope3"], "keywords") == 0.65
    assert agent.min_similarity_for(["pef", "allocation"], "keywords") == 0.65
    assert agent.min_similarity_for(["tariff"], "keywords") == 0.75          # not a standard
    assert agent.min_similarity_for(["scope3"], "model") == 0.75             # guessed by the model, not named
    assert agent.min_similarity_for([], "none") == 0.75
    threshold(monkeypatch, 0.5, topic=0.65)                                    # never stricter than the general one
    assert agent.min_similarity_for(["scope3"], "keywords") == 0.5


def test_vague_standards_question_with_our_gets_a_cited_answer(client, user_headers, scope2_doc, monkeypatch, fake_ai):
    # below the general cut-off but above the topic cut-off: answered from the documents,
    # not sent to the data tools because of "our"
    threshold(monkeypatch, 0.99, topic=0.0)
    use_model(monkeypatch, never_called)
    fake_ai.script = lambda p: {"answer": "Contractual instruments such as renewable energy certificates [D1].",
                                "citations": ["D1"], "found": True}
    _, events = ask(client, user_headers, "What does our buyer need for Scope 2 market-based reporting?")
    d = done(events)
    assert d["outcome"] == "ok" and d["citations"] and d["tool_calls"] == []


def test_upload_takes_topics(client, headers, conn):
    file = {"file": ("t.txt", b"Suppliers report scope 2 every month.", "text/plain")}
    r = client.post("/assistant/documents", headers=headers, data={"title": "Topic upload", "topics": "scope2,nonsense"},
                    files=file)
    assert r.status_code == 422 and "nonsense" in r.text
    r = client.post("/assistant/documents", headers=headers, data={"title": "Topic upload", "topics": "scope2", "year": "2024"},
                    files=file)
    assert r.status_code == 201, r.text
    row = conn.execute("select d.topics, d.year, c.topic, c.year as cy from public.kb_documents d join public.kb_chunks c "
                       "on c.document_id = d.id where d.id = %s", (r.json()["document_id"],)).fetchone()
    assert row["topics"] == ["scope2"] and row["year"] == 2024 and row["topic"] == ["scope2"] and row["cy"] == 2024
    conn.execute("delete from public.kb_documents where id = %s", (r.json()["document_id"],))
    conn.commit()


# ---------------------------------------------------------------------------
# Reference tables from the database
# ---------------------------------------------------------------------------
def test_reference_documents_match_the_tables(client, user_headers, conn, monkeypatch, fake_ai):
    out = reference.refresh(conn)
    conn.commit()
    factors = next(r for r in out if r["title"] == reference.FACTORS_TITLE)
    assert factors["status"] == "ready"
    assert next(r for r in out if r["title"] == reference.TARIFFS_TITLE)["status"] == "ready"   # the seeded BERC classes
    tariffs_text = reference.tariffs_markdown(conn)
    assert "## MT-3 (11 kV, 50 to 5000 kW)" in tariffs_text and "Peak (17:00 to 23:00): 16.06 BDT per kWh" in tariffs_text
    assert "80% of the sanctioned load" in tariffs_text and "28.01.0000.012.04.003.26.2521" in tariffs_text
    text = reference.factors_markdown(conn)
    assert "0.62 kg CO2e per kWh" in text and "Not yet verified." in text and "56100 kg CO2e per TJ" in text
    doc = conn.execute("select id, doc_type, topics from public.kb_documents where title = %s", (reference.FACTORS_TITLE,)).fetchone()
    assert doc["doc_type"] == "reference" and doc["topics"] == ["electricity_factor", "fuel_factor"]

    # rebuilding keeps the document ids; a new tariff row appears in the tariff document
    tdoc = conn.execute("select id from public.kb_documents where title = %s", (reference.TARIFFS_TITLE,)).fetchone()["id"]
    conn.execute("""insert into public.tariff_templates (name, customer_class, peak_start, peak_end, peak_rate, offpeak_rate,
                    effective_from, source_url) values ('Test tariff', 'test-class', '17:00', '23:00', 1.5, 1.0, '2026-01-01',
                    'https://example.org/test-order')""")
    out = reference.refresh(conn)
    assert conn.execute("select id from public.kb_documents where title = %s", (reference.FACTORS_TITLE,)).fetchone()["id"] == doc["id"]
    assert next(r for r in out if r["title"] == reference.TARIFFS_TITLE)["status"] == "ready"
    assert conn.execute("select id from public.kb_documents where title = %s", (reference.TARIFFS_TITLE,)).fetchone()["id"] == tdoc
    assert "test-class" in reference.tariffs_markdown(conn)
    conn.commit()

    def script(params):
        assert reference.FACTORS_TITLE in params["messages"][0]["content"]
        return {"answer": "The grid electricity factor is 0.62 kg CO2e per kWh [D1].", "citations": ["D1"], "found": True}

    use_model(monkeypatch, never_called)
    fake_ai.script = script
    _, events = ask(client, user_headers, "What grid emission factor does GreenThread use for Bangladesh?")
    d = done(events)
    assert d["outcome"] == "ok" and d["citations"][0]["doc_type"] == "reference"
    assert d["citations"][0]["section_path"].startswith(reference.FACTORS_TITLE)

    conn.execute("delete from public.tariff_templates where customer_class = 'test-class'")
    reference.refresh(conn)
    assert "test-class" not in reference.tariffs_markdown(conn)
    conn.commit()


# ---------------------------------------------------------------------------
# BGE-M3 and re-embedding
# ---------------------------------------------------------------------------
def test_bge_column_and_reembed(conn):
    bge = store.get_embeddings("bge-m3")
    assert store.spec_of(bge) == ("hashing/hash-1024", 1024)
    out = index(conn, f"BGE doc {uuid.uuid4().hex[:6]}", "স্কোপ ২ নির্গমন হলো কেনা বিদ্যুতের পরোক্ষ নির্গমন। Scope 2 Bangla text.",
                ["scope2"], emb=bge)
    row = conn.execute("select embedding is null as no_openai, embedding_bge is not null as has_bge, embedding_model "
                       "from public.kb_chunks where document_id = %s", (out["document_id"],)).fetchone()
    assert row == {"no_openai": True, "has_bge": True, "embedding_model": "hashing/hash-1024"}
    hits = store.PgVectorStore(conn, bge, factory_id=FACTORY).similarity_search_with_score("স্কোপ ২ নির্গমন", topics=["scope2"])
    assert hits and hits[0][0].metadata["document_id"] == out["document_id"]

    spec = importlib.util.spec_from_file_location("reembed_kb", ROOT / "scripts/reembed_kb.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    n = mod.reembed(conn, store.get_embeddings("text-embedding-3-small"))
    assert n >= 1
    row = conn.execute("select embedding is not null as has_openai, embedding_bge is not null as has_bge, embedding_model "
                       "from public.kb_chunks where document_id = %s", (out["document_id"],)).fetchone()
    assert row == {"has_openai": True, "has_bge": True, "embedding_model": "hashing/hash-1536"}
    assert mod.reembed(conn, store.get_embeddings("text-embedding-3-small")) == 0, "nothing left to re-embed"
    conn.execute("delete from public.kb_documents where id = %s", (out["document_id"],))
    conn.commit()


def test_unknown_embedding_model_is_refused():
    with pytest.raises(store.NotConfigured):
        store.get_embeddings("text-embedding-ada-002")


def test_starter_list_has_tags_and_records_the_pefcr_version():
    import json

    items = json.loads((ROOT / "scripts/kb_starter.json").read_text())["documents"]
    for it in items:
        assert set(it["topics"]) <= set(topics.TOPICS), it["title"]
        assert it.get("skip") or it["url"].startswith("https://")
        assert "TODO" not in it, it["title"]
    pef = next(it for it in items if "PEF" in it["title"])
    assert not pef.get("skip")
    assert (pef["version"], pef["year"], pef["url"]) == ("3.1", 2025, "https://www.2bpolicy.eu/facilitation")
