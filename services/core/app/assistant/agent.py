"""Compliance assistant: retrieved passages + factory-data tools + a chat model through LangChain
(Gemini via langchain-google-genai with LLM_PROVIDER=gemini, the default; Claude via
langchain-anthropic with LLM_PROVIDER=anthropic).

Retrieval (plan 3): the question's topic comes from a keyword map (small model as
fallback); the top 4 passages within that topic are searched; if the best one is
below 0.75 similarity (0.65 when the question names a standard, RETRIEVAL_MIN_SIMILARITY
and RETRIEVAL_MIN_SIMILARITY_TOPIC), a knowledge question is answered "not found in the
knowledge base" without calling the model. Each cited passage carries its source,
year and section path.

Routing (plan 3): a knowledge question with matching passages goes to the
standards_qa prompt (the strong model, JSON schema: answer, citations, found); questions
about the factory's own data go to the tool-using agent. Every call is logged to
ai_usage and stops once the factory's monthly AI budget is spent.

Grounding rules, enforced in code and not only in the prompt:
  * every answer must cite at least one source: a passage [D#] or a tool result [T#];
    an answer with no valid citation becomes "not found in your documents"
  * every number in the answer must appear in a cited tool result, a passage or
    the question (allowing rounding and kg<->t, kWh<->MWh, share<->% conversions);
    otherwise the model gets one chance to fix it, then the answer is withheld
  * the model never sees another factory's data: tools and search run as the user

No temperature is set (newer Claude models do not take one), so determinism comes
from these checks rather than from sampling settings.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime
from zoneinfo import ZoneInfo

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage

from ..ai import client as ai
from ..ai import prompts
from ..ai.models import fallback_for, model_for, provider
from ..ai.schemas import StandardsAnswer
from ..config import get_settings
from . import topics as topic_tags
from .store import MAX_K, NotConfigured, PgVectorStore, QuotaExceeded, get_embeddings
from .tools import build_tools

MAX_TOOL_ROUNDS = 5
NOT_FOUND = "NOT_FOUND"
NOT_FOUND_TEXT = {
    "en": "Not found in your documents. I could not find a source for this in your documents or your factory's data.",
    "bn": "আপনার নথিতে পাওয়া যায়নি। আপনার নথি বা কারখানার তথ্যে এর কোনো উৎস খুঁজে পাইনি।",
}
NOT_IN_KB_TEXT = {
    "en": "Not found in the knowledge base. No passage in the indexed standards and documents answers this closely enough.",
    "bn": "জ্ঞানভান্ডারে পাওয়া যায়নি। সংরক্ষিত মানদণ্ড ও নথির কোনো অংশ এই প্রশ্নের যথেষ্ট কাছাকাছি উত্তর দেয় না।",
}
UNVERIFIED_TEXT = {
    "en": "I could not give an answer whose figures all come from your data and documents, so I have not answered.",
    "bn": "সব সংখ্যা আপনার তথ্য ও নথি থেকে নেওয়া এমন উত্তর দিতে পারিনি, তাই উত্তর দিইনি।",
}
BANGLA = re.compile(r"[ঀ-৿]")
LABEL = re.compile(r"\[(D|T)(\d+)\]")
NUMBER = re.compile(r"(?<![\w.])-?\d[\d,]*(?:\.\d+)?")
SCALES = (1, 1e-3, 1e3, 100, 1e-2)       # same unit, kg->t / kWh->MWh, t->kg, share->%, %->share

SYSTEM = """You are GreenThread's compliance assistant for the garment factory "{factory}" in {country}. \
Today is {today} ({tz}). You help plant managers and compliance officers with emissions reporting, \
buyer requirements and energy use.

Rules:
1. Use only the document passages below (labelled [D1], [D2], ...) and the results of your tools \
(each result starts with its label, [T1], [T2], ...). Do not use outside knowledge.
2. End every sentence that states a fact with the label(s) of its source, e.g. "... [D2]" or "... [T1]".
3. Every number must be copied from a tool result or a passage (rounding is fine). Do not do arithmetic \
yourself: the tools return totals.
4. For this factory's energy, emissions, energy per piece, recommendations, orders or schedules, call a tool. \
"Last week" means the seven local days before today. If the figures show what changed but not why, say what \
changed and on which line, and that the data does not show the cause.
5. If the passages and tools do not answer the question, reply with exactly NOT_FOUND and nothing else.
6. Answer in the language of the question (Bangla or English), briefly.

Document passages:
{passages}"""


def language_of(text: str) -> str:
    return "bn" if BANGLA.search(text) else "en"


def to_ascii_digits(s: str) -> str:
    return s.translate(str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789"))


def numbers_in(text: str) -> list[float]:
    out = []
    for m in NUMBER.findall(to_ascii_digits(text)):
        try:
            out.append(float(m.replace(",", "")))
        except ValueError:
            pass
    return out


def unverified_numbers(answer: str, context: str, scales: tuple[float, ...] = SCALES) -> list[str]:
    """Numbers in the answer that no source supports. Small integers (0-10, e.g.
    "Scope 3", list counts) are exempt; citation labels and list markers are ignored."""
    body = LABEL.sub(" ", to_ascii_digits(answer))
    body = re.sub(r"(?m)^\s*\d+[.)]\s", " ", body)
    known = numbers_in(context)
    bad = []
    for raw in NUMBER.findall(body):
        try:
            a = float(raw.replace(",", ""))
        except ValueError:
            continue
        if a.is_integer() and 0 <= a <= 10:
            continue
        decimals = len(raw.split(".")[1]) if "." in raw else 0
        tol = max(0.5 * 10 ** -decimals, 1e-9)
        ok = any(abs(a - c * s) <= max(tol, 0.005 * abs(c * s)) for c in known for s in scales)
        if not ok:
            bad.append(raw)
    return bad


def text_of(msg: BaseMessage) -> str:
    c = msg.content
    if isinstance(c, str):
        return c
    return "".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")


# The web app stops waiting for an answer after 180 s (apps/web/lib/core.ts), so a slow
# model must be given up on well before that: each call gets CALL_S, then the fallback
# model takes over; the whole answer gets ANSWER_S.
CALL_S = 40.0
ANSWER_S = 150.0


def get_chat_model(name: str | None = None):
    """The assistant's chat model for LLM_PROVIDER: Gemini through langchain-google-genai
    (GEMINI_API_KEY) or Claude through langchain-anthropic (ANTHROPIC_API_KEY)."""
    if provider() == "gemini":
        key = ai.gemini_key()
        if not key:
            raise NotConfigured("GEMINI_API_KEY is not set")
        from langchain_google_genai import ChatGoogleGenerativeAI

        # thinking tokens count against max_output_tokens on Gemini: leave room for them
        return ChatGoogleGenerativeAI(model=name or model_for("assistant"), google_api_key=key,
                                      max_output_tokens=4096 + ai.THINKING_ALLOWANCE["medium"], max_retries=1, timeout=CALL_S)
    if not os.environ.get("ANTHROPIC_API_KEY"):
        raise NotConfigured("ANTHROPIC_API_KEY is not set")
    from langchain_anthropic import ChatAnthropic

    return ChatAnthropic(model=name or model_for("assistant"), max_tokens=4096, max_retries=1, timeout=CALL_S)


@dataclass
class Sources:
    passages: list[dict] = field(default_factory=list)      # D1..Dn
    tool_results: list[dict] = field(default_factory=list)  # T1..Tn

    def add_passages(self, scored, min_similarity: float | None = None) -> list[dict]:
        """Keep the top 4 when the best passage reaches the similarity threshold; none otherwise."""
        s = get_settings()
        cut = s.retrieval_min_similarity if min_similarity is None else min_similarity
        scored = sorted(scored, key=lambda x: -x[1])[:MAX_K]
        if not scored or scored[0][1] < cut:
            return []
        new = []
        seen = {p["chunk_id"] for p in self.passages}
        for doc, sim in scored:
            if doc.metadata["chunk_id"] in seen:
                continue
            item = {"label": f"D{len(self.passages) + 1}", "type": "document", "similarity": round(sim, 3),
                    "text": doc.page_content, **{k: doc.metadata.get(k) for k in
                                                ("chunk_id", "document_id", "chunk_index", "title", "source_url", "page",
                                                 "doc_type", "source", "year", "section_title", "section_path", "topic")}}
            self.passages.append(item)
            seen.add(item["chunk_id"])
            new.append(item)
        return new

    def passages_block(self) -> str:
        if not self.passages:
            return "(no passage matched this question)"
        blocks = []
        for p in self.passages:
            where = p.get("section_path") or p["title"]
            if p.get("page"):
                where += f", page {p['page']}"
            origin = ", ".join(str(x) for x in (p.get("source"), p.get("year")) if x)
            blocks.append(f"[{p['label']}] {where}" + (f" ({origin})" if origin else "") + f":\n{p['text']}")
        return "\n\n".join(blocks)

    def context_text(self) -> str:
        return "\n".join([p["text"] for p in self.passages] + [t["result"] for t in self.tool_results])

    def labels(self) -> set[str]:
        return {p["label"] for p in self.passages} | {t["label"] for t in self.tool_results}

    def citation(self, label: str) -> dict | None:
        for p in self.passages:
            if p["label"] == label:
                return {k: v for k, v in p.items() if k != "text"} | {"excerpt": p["text"][:400]}
        for t in self.tool_results:
            if t["label"] == label:
                return {"label": label, "type": "tool", "tool": t["tool"], "args": t["args"],
                        "source": json.loads(t["result"]).get("source")}
        return None


_DEFAULT = object()
PASSAGE_CHARS = 1600            # context trimming: four passages of about 400 tokens each


def log_chat_usage(conn, reply, factory_id: str, user_id: str | None, model: str) -> None:
    """ai_usage row for one LangChain chat call (the data agent)."""
    meta = getattr(reply, "usage_metadata", None)
    if not meta:
        return
    details = meta.get("input_token_details") or {}
    read, write = int(details.get("cache_read") or 0), int(details.get("cache_creation") or 0)
    usage = {"input_tokens": max(int(meta.get("input_tokens") or 0) - read - write, 0),
             "output_tokens": int(meta.get("output_tokens") or 0), "cache_read_input_tokens": read,
             "cache_creation_input_tokens": write}
    ai.log_usage(conn, task="assistant", model=model, outcome="ok", factory_id=factory_id, user_id=user_id,
                 usage=usage)


def standards_answer(conn, user: dict, factory: dict, question: str, src: "Sources", lang: str, topics: list[str],
                     deadline: float | None = None) -> dict:
    """standards_qa: answer only from the (at most 4, trimmed) passages, then check
    the citations and numbers in Python."""
    blocks = []
    for p in src.passages:
        where = p.get("section_path") or p["title"]
        origin = ", ".join(str(x) for x in (p.get("source"), p.get("year")) if x)
        blocks.append(f"[{p['label']}] {where}" + (f" ({origin})" if origin else "") + f":\n{p['text'][:PASSAGE_CHARS]}")
    content = "Question:\n" + question + "\n\nPassages:\n\n" + "\n\n".join(blocks)
    req = ai.Request(task="standards_qa", system=ai.system_blocks(prompts.text("standards_qa")), content=content,
                     schema=StandardsAnswer, max_tokens=2048, timeout=CALL_S, deadline=deadline)
    out = ai.structured_call(conn, req, factory_id=factory["id"], user_id=user.get("sub"), ref="assistant")
    base = {"language": lang, "tool_calls": [], "topics": topics, "unverified_numbers": [], "route": "standards_qa"}
    labels = {p["label"] for p in src.passages}
    cited = [c for c in dict.fromkeys(out.citations + [f"{k}{n}" for k, n in LABEL.findall(out.answer)]) if c in labels]
    if not out.found or not cited:
        return {**base, "text": NOT_IN_KB_TEXT[lang], "citations": [], "not_found": True, "outcome": "not_found_kb"}
    context = "\n".join(p["text"][:PASSAGE_CHARS] for p in src.passages) + "\n" + question
    bad = unverified_numbers(out.answer, context)
    if bad:
        return {**base, "text": UNVERIFIED_TEXT[lang], "citations": [], "not_found": True, "outcome": "unverified",
                "unverified_numbers": bad}
    text = LABEL.sub(lambda m: m.group(0) if f"{m.group(1)}{m.group(2)}" in labels else "", out.answer).strip()
    return {**base, "text": text, "citations": [c for c in (src.citation(lb) for lb in cited) if c], "not_found": False,
            "outcome": "ok"}


log = logging.getLogger("greenthread.assistant")


def min_similarity_for(topics: list[str], how: str) -> float:
    """The similarity cut-off for a question: RETRIEVAL_MIN_SIMILARITY_TOPIC (never above
    RETRIEVAL_MIN_SIMILARITY) when its keywords name a standard, since the search then stays
    within that standard's documents; RETRIEVAL_MIN_SIMILARITY otherwise."""
    s = get_settings()
    if how == "keywords" and any(t in topic_tags.STANDARD_TOPICS for t in topics):
        return min(s.retrieval_min_similarity_topic, s.retrieval_min_similarity)
    return s.retrieval_min_similarity


def run(conn, user: dict, factory: dict, question: str, history: list[dict] | None = None,
        model=None, embeddings=None, topic_classifier=_DEFAULT) -> Iterator[tuple[str, dict]]:
    """Answer one question. Yields (event, data): status, sources, tool, answer.
    Raises ai.Busy when neither model answers in time."""
    lang = language_of(question)
    tz = factory["timezone"]
    src = Sources()
    t0 = time.monotonic()
    deadline = t0 + ANSWER_S

    def took(since: float) -> str:
        return f"{time.monotonic() - since:.1f}s"

    if topic_classifier is _DEFAULT:
        topic_classifier = topic_tags.model_classifier(conn, factory["id"], user.get("sub"))
    t = time.monotonic()
    topics, how = topic_tags.classify_question(question, topic_classifier)
    data_question = topic_tags.is_data_question(question, topics if how == "keywords" else ())
    log.info("ask: topics %s (%s), data question %s, %s", topics or "none", how, data_question, took(t))

    yield "status", {"step": "searching_documents", "topics": topics}
    searched = False
    t = time.monotonic()
    try:
        store = PgVectorStore(conn, embeddings or get_embeddings(), factory_id=factory["id"], user=user)
        found = src.add_passages(store.similarity_search_with_score(question, k=get_settings().retrieval_k, topics=topics),
                                 min_similarity_for(topics, how))
        searched = True
    except NotConfigured:
        store, found = None, []
    except Exception as e:  # noqa: BLE001 - document search is optional for questions about the factory's data
        if not (ai.is_busy(e) or isinstance(e, QuotaExceeded)):
            raise
        log.warning("ask: document search is unavailable (%s)", type(e).__name__)
        if not data_question:
            raise ai.Busy("document search is busy") from e
        store, found = None, []
    log.info("ask: document search found %d passages, %s", len(found), took(t))
    yield "sources", {"passages": [{k: v for k, v in p.items() if k != "text"} for p in found], "topics": topics,
                      "topic_source": how}

    if searched and topics and not found and not data_question:
        # a knowledge question with no passage close enough: say so, without calling the model
        yield "answer", {"text": NOT_IN_KB_TEXT[lang], "citations": [], "not_found": True, "outcome": "not_found_kb",
                         "unverified_numbers": [], "language": lang, "tool_calls": [], "topics": topics}
        return
    if found and topics and not data_question:
        yield "status", {"step": "answering_from_documents"}
        yield "answer", standards_answer(conn, user, factory, question, src, lang, topics, deadline)
        return
    name = model_for("assistant")
    ai.check_budget(conn, factory["id"], task="assistant", model=name, user_id=user.get("sub"))

    tools = {t.name: t for t in build_tools(conn, user, factory["id"], tz)}
    llm = (model or get_chat_model()).bind_tools(list(tools.values()))
    today = datetime.now(ZoneInfo(tz)).date().isoformat()

    def system() -> SystemMessage:
        return SystemMessage(SYSTEM.format(factory=factory["name"], country=factory.get("country", "BD"), today=today, tz=tz,
                                           passages=src.passages_block()))

    convo: list[BaseMessage] = []
    for h in (history or [])[-6:]:
        convo.append(HumanMessage(h["content"]) if h["role"] == "user" else AIMessage(h["content"]))
    convo.append(HumanMessage(question))

    def agent_turn() -> Iterator[tuple[str, dict]]:
        """Tool loop; yields tool events and returns the final text (None if it never settles)."""
        for _ in range(MAX_TOOL_ROUNDS):
            ai.check_budget(conn, factory["id"], task="assistant", model=name, user_id=user.get("sub"))
            t = time.monotonic()
            # Gemini takes a timeout per call: never longer than what is left for the answer
            limit = {"timeout": ai.time_for_call(CALL_S, deadline)}
            try:
                reply = llm.invoke([system(), *convo], **(limit if provider() == "gemini" else {}))
            except Exception as e:
                if not ai.is_busy(e):
                    raise
                log.warning("ask: %s is busy after %s (%s)", name, took(t), type(e).__name__)
                ai.log_usage(conn, task="assistant", model=name, outcome="error", factory_id=factory["id"],
                             user_id=user.get("sub"))
                raise ai.Busy(f"{name} did not answer") from e
            log.info("ask: model round %s, %s, tool calls: %s", len(convo), took(t),
                     ", ".join(tc["name"] for tc in reply.tool_calls) or "none")
            log_chat_usage(conn, reply, factory["id"], user.get("sub"), name)
            convo.append(reply)
            if not reply.tool_calls:
                return text_of(reply).strip()
            for tc in reply.tool_calls:
                yield "tool", {"name": tc["name"], "args": tc["args"]}
                tool = tools.get(tc["name"])
                if tool is None:
                    result = json.dumps({"error": f"unknown tool {tc['name']}"})
                else:
                    t = time.monotonic()
                    try:
                        result = tool.invoke(tc["args"])
                    except Exception as e:  # noqa: BLE001 - report tool errors to the model
                        result = json.dumps({"error": str(e)[:300]})
                    log.info("ask: tool %s, %s", tc["name"], took(t))
                label = f"T{len(src.tool_results) + 1}"
                src.tool_results.append({"label": label, "tool": tc["name"], "args": tc["args"], "result": result})
                convo.append(ToolMessage(f"[{label}] {result}", tool_call_id=tc["id"]))
        return None

    def answer_with_model() -> Iterator[tuple[str, dict]]:
        """The tool loop, then the citation and number checks; returns (answer, outcome, unverified)."""
        answer = yield from agent_turn()

        outcome, unverified = "ok", []
        for attempt in range(2):
            if answer is None or answer.strip().upper().startswith(NOT_FOUND):
                outcome = "not_found"
                break
            cited = [f"{k}{n}" for k, n in LABEL.findall(answer)]
            valid = [c for c in cited if c in src.labels()]
            if not valid:
                outcome = "not_found"
                break
            unverified = unverified_numbers(answer, src.context_text() + "\n" + question + "\n" + today)
            if not unverified:
                outcome = "ok"
                break
            outcome = "unverified"
            if attempt == 0:
                convo.append(HumanMessage(
                    f"These figures are not in the tool results or passages: {', '.join(unverified)}. Rewrite the answer "
                    "using only figures from the labelled sources (call a tool if you need a total), or reply NOT_FOUND."))
                answer = yield from agent_turn()
        return answer, outcome, unverified

    start = list(convo)
    try:
        answer, outcome, unverified = yield from answer_with_model()
    except ai.Busy:
        other = fallback_for(name)
        if other is None or deadline - time.monotonic() < ai.MIN_CALL_S:
            raise
        # start over: the first model's tool calls carry signatures only it can read
        log.warning("ask: answering with %s instead", other)
        name, convo = other, start
        src.tool_results.clear()
        llm = get_chat_model(other).bind_tools(list(tools.values()))
        yield "status", {"step": "trying_another_model"}
        answer, outcome, unverified = yield from answer_with_model()

    if outcome == "ok":
        # drop labels that point at nothing
        text = LABEL.sub(lambda m: m.group(0) if f"{m.group(1)}{m.group(2)}" in src.labels() else "", answer).strip()
        labels = list(dict.fromkeys(f"{k}{n}" for k, n in LABEL.findall(text)))
        citations = [c for c in (src.citation(lb) for lb in labels) if c]
    else:
        text = (UNVERIFIED_TEXT if outcome == "unverified" else NOT_FOUND_TEXT)[lang]
        citations = []
    log.info("ask: answered (%s) in %s", outcome, took(t0))
    yield "answer", {"text": text, "citations": citations, "not_found": outcome != "ok", "outcome": outcome,
                     "unverified_numbers": unverified if outcome == "unverified" else [], "language": lang,
                     "tool_calls": [{"label": t["label"], "tool": t["tool"], "args": t["args"]} for t in src.tool_results],
                     "topics": topics}
