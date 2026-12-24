"""Topic tags for knowledge-base chunks and questions (plan 3, knowledge base).

Questions are classified with a keyword map first; only when no keyword matches
(and the question is not about the factory's own data) is the small model asked.
Chunks get their document's topics, narrowed to the ones their own text mentions.
"""
from __future__ import annotations

import re
from functools import lru_cache

# The tag vocabulary. Keys are stored in kb_documents.topics and kb_chunks.topic.
KEYWORDS: dict[str, tuple[str, ...]] = {
    "scope1": ("scope 1", "scope one", "direct emissions", "stationary combustion", "mobile combustion",
               "fugitive emissions", "স্কোপ ১", "স্কোপ 1"),
    "scope2": ("scope 2", "scope two", "market-based", "market based", "location-based", "location based",
               "purchased electricity", "renewable energy certificate", "energy attribute certificate",
               "স্কোপ ২", "স্কোপ 2"),
    "scope3": ("scope 3", "scope three", "value chain", "upstream", "downstream", "purchased goods",
               "স্কোপ ৩", "স্কোপ 3"),
    "product_footprint": ("product footprint", "product carbon footprint", "carbon footprint of a product",
                          "life cycle", "lifecycle", "life-cycle", "cradle-to-gate", "cradle to gate", "pcf",
                          "functional unit", "পণ্যের কার্বন"),
    "pef": ("pef", "pefcr", "product environmental footprint", "category rules"),
    "allocation": ("allocation", "allocate", "allocated", "বণ্টন"),
    "dpp": ("digital product passport", "product passport", "dpp", "ডিজিটাল পণ্য পাসপোর্ট"),
    "regulation": ("espr", "ecodesign", "regulation", "delegated act", "directive", "textiles strategy", "প্রবিধান"),
    "electricity_factor": ("grid", "electricity factor", "grid factor", "grid emission", "electricity emission factor",
                           "kg co2e per kwh", "kg co2e/kwh", "t co2/mwh", "গ্রিড", "বিদ্যুতের নির্গমন"),
    "fuel_factor": ("fuel factor", "natural gas", "diesel", "calorific", "ncv", "net calorific", "fuel emission factor",
                    "ipcc", "প্রাকৃতিক গ্যাস", "ডিজেল"),
    "tariff": ("tariff", "berc", "time-of-use", "time of use", "peak rate", "off-peak rate", "offpeak rate",
               "demand charge", "ট্যারিফ", "বিদ্যুতের দাম"),
    "iso14064": ("iso 14064", "iso14064", "iso 14067"),
    "buyer_requirements": ("buyer code", "supplier code", "code of conduct", "brand require", "buyer require",
                           "requires suppliers", "require suppliers", "buyer requirement", "ক্রেতার শর্ত"),
}
TOPICS = tuple(KEYWORDS)

# "emission factor" alone could be either; tag both.
_EXTRA = {"emission factor": ("electricity_factor", "fuel_factor"), "নির্গমন গুণক": ("electricity_factor", "fuel_factor")}

DOC_TYPE_TOPICS = {"buyer_code": ("buyer_requirements",), "regulation": ("regulation",)}

# Words that make a question about this factory's own data (answered by tools, not documents).
DATA_WORDS = ("our ", "we ", "my ", "us ", "last week", "last month", "this week", "this month", "yesterday", "today",
              "order", "po-", "line ", "machine", "this factory", "the factory", "আমাদের", "আমার", "গত সপ্তাহ", "গত মাস",
              "অর্ডার")


def _pattern(word: str) -> re.Pattern:
    # word boundaries for Latin keywords so "pef" does not match "perfect"; plain substring for Bangla
    if re.search(r"[a-z0-9]", word):
        return re.compile(r"(?<![a-z0-9])" + re.escape(word) + r"(?![a-z0-9])")
    return re.compile(re.escape(word))


@lru_cache
def _compiled() -> list[tuple[re.Pattern, tuple[str, ...]]]:
    out = [(_pattern(w), (t,)) for t, words in KEYWORDS.items() for w in words]
    out += [(_pattern(w), ts) for w, ts in _EXTRA.items()]
    return out


def keyword_topics(text: str) -> list[str]:
    """Topics whose keywords appear in the text, in vocabulary order."""
    low = text.lower()
    found: set[str] = set()
    for pat, ts in _compiled():
        if pat.search(low):
            found.update(ts)
    return [t for t in TOPICS if t in found]


# Topics that name a standard or regulation. "Our", "we" or "my" alone do not make a
# question about one of these a data question ("What does our buyer need for Scope 3?").
STANDARD_TOPICS = ("scope1", "scope2", "scope3", "product_footprint", "pef", "dpp", "regulation", "iso14064",
                   "buyer_requirements")
PRONOUN_WORDS = ("our ", "we ", "my ", "us ", "আমাদের", "আমার")


def is_data_question(question: str, topics: list[str] | tuple[str, ...] = ()) -> bool:
    """True when the question is about this factory's own data (answered by tools).
    Pass the question's keyword topics: a question that names a standard and only
    says "our"/"we"/"my" stays a standards question."""
    low = " " + question.lower() + " "
    if any(w in low for w in DATA_WORDS if w not in PRONOUN_WORDS):
        return True
    if any(w in low for w in PRONOUN_WORDS):
        return not any(t in STANDARD_TOPICS for t in topics)
    return False


def chunk_topics(text: str, doc_topics: list[str] | None, doc_type: str | None = None) -> list[str]:
    """A chunk's tags: its document's topics narrowed to those its text mentions
    (all of them when it mentions none), plus the document type's default topic."""
    base = list(dict.fromkeys([*(doc_topics or []), *DOC_TYPE_TOPICS.get(doc_type or "", ())]))
    mentioned = keyword_topics(text)
    if not base:
        return mentioned
    narrowed = [t for t in base if t in mentioned]
    keep = list(DOC_TYPE_TOPICS.get(doc_type or "", ()))
    return list(dict.fromkeys([*(narrowed or base), *keep]))


def model_classifier(conn=None, factory_id: str | None = None, user_id: str | None = None):
    """The small model (TOPIC_MODEL: Gemini Flash-Lite or Claude Haiku) as a fallback
    classifier: a function question -> topics, or None when the LLM provider has no
    credentials. Calls go through app.ai.client, so they are logged and count against
    the budget."""
    from ..ai import client as ai
    from ..ai.schemas import Topics

    if conn is None or not ai.configured():
        return None

    system = ai.system_blocks("Classify the question into topic tags for a garment-industry emissions knowledge base. "
                              "Allowed tags: " + ", ".join(TOPICS) + ". Return at most three tags, or none if the "
                              "question fits none of them.")

    def classify(question: str) -> list[str]:
        out = ai.structured_call(conn, ai.Request(task="topic", system=system, content=question, schema=Topics,
                                                  max_tokens=256, effort="low", timeout=15), factory_id=factory_id, user_id=user_id,
                                 ref="topic")
        return [t for t in out.topics if t in TOPICS][:3]

    return classify


def classify_question(question: str, fallback=None) -> tuple[list[str], str]:
    """(topics, how): keyword map first, then the small model for knowledge questions."""
    found = keyword_topics(question)
    if found:
        return found, "keywords"
    if fallback is not None and not is_data_question(question):
        try:
            return fallback(question), "model"
        except Exception:  # noqa: BLE001 - a failed classification means no topic filter
            return [], "none"
    return [], "none"
