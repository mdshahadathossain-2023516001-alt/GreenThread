"""Knowledge base: load, split, embed and store documents; retrieve passages.

Load   PDF (pypdf, one Document per page, with the PDF outline), web page (httpx +
       HTML text), plain text
Split  by section (PDF outline, else heading detection: chapters, articles, annexes,
       numbered and Markdown headings), then any section over 1,500 characters with
       a 150-character overlap; every piece keeps its section title and path
Tag    topics from the document's tags narrowed by the chunk's own text (topics.py)
Embed  EMBEDDINGS_PROVIDER (gemini, the default; openai; hashing for tests) and
       EMBEDDING_MODEL: Gemini gemini-embedding-2 or OpenAI text-embedding-3-small at
       1,536 dimensions (column `embedding`), or BGE-M3 (1,024, column
       `embedding_bge`). Each chunk records "provider/model" in embedding_model and a
       search compares only chunks of the query's own model
Store  PgVectorStore, a LangChain VectorStore over Supabase pgvector (kb_chunks);
       writes use the service connection, searches run as the asking user and
       return at most 4 passages, optionally within topics
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import os
import re
from collections.abc import Iterable
from html.parser import HTMLParser

import httpx
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.vectorstores import VectorStore
from langchain_text_splitters import RecursiveCharacterTextSplitter

from . import topics as topic_tags
from .auth import as_user

DIMENSIONS = 1536                       # kb_chunks.embedding: OpenAI text-embedding-3-small, Gemini at 1,536
BGE_DIMENSIONS = 1024                   # BGE-M3, column kb_chunks.embedding_bge
MODEL_DIMENSIONS = {"text-embedding-3-small": DIMENSIONS, "gemini-embedding-2": DIMENSIONS,
                    "gemini-embedding-001": DIMENSIONS, "bge-m3": BGE_DIMENSIONS, "BAAI/bge-m3": BGE_DIMENSIONS}
PROVIDERS = ("gemini", "openai", "hashing")
DEFAULT_MODEL = {"gemini": "gemini-embedding-2", "openai": "text-embedding-3-small", "hashing": "hash"}
CHUNK_SIZE, CHUNK_OVERLAP = 1500, 150
MAX_K = 4                               # never send more than 4 passages to the model


class NotConfigured(RuntimeError):
    pass


def model_dimensions(model: str) -> int:
    try:
        return MODEL_DIMENSIONS[model]
    except KeyError:
        raise NotConfigured(f"EMBEDDING_MODEL {model!r} is not supported; use gemini-embedding-2, gemini-embedding-001, "
                            "text-embedding-3-small or bge-m3") from None


def column_for(dims: int) -> str:
    return {DIMENSIONS: "embedding", BGE_DIMENSIONS: "embedding_bge"}[dims]


def vector_literal(v: list[float], dims: int = DIMENSIONS) -> str:
    """pgvector text form; avoids depending on the type's schema being on the search path."""
    if len(v) != dims:
        raise ValueError(f"embedding has {len(v)} dimensions, expected {dims}")
    return "[" + ",".join(f"{x:.7g}" for x in v) + "]"


# ---------------------------------------------------------------------------
# Embeddings
# ---------------------------------------------------------------------------
class HashingEmbeddings(Embeddings):
    """Offline embeddings for tests and local development only: hashed word
    counts, L2-normalised. Overlapping words give high cosine similarity; there is
    no semantic understanding. Never used unless EMBEDDINGS_PROVIDER=hashing."""

    def __init__(self, size: int = DIMENSIONS):
        self.size = size

    def _embed(self, text: str) -> list[float]:
        v = [0.0] * self.size
        for w in re.findall(r"\w+", text.lower()):
            if len(w) < 3:
                continue
            h = int.from_bytes(hashlib.blake2b(w.encode(), digest_size=8).digest(), "big")
            v[h % self.size] += 1.0
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / n for x in v]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [self._embed(t) for t in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._embed(text)


class BgeM3Embeddings(Embeddings):
    """BGE-M3 dense vectors (1,024 dimensions, normalised).

    With BGE_M3_URL set, calls a hosted inference endpoint that takes
    {"inputs": [...]} and returns one vector per input (the Hugging Face text
    embeddings inference format); an optional HF_TOKEN is sent as a bearer token.
    Otherwise runs the model in this service with sentence-transformers, if installed.
    """

    def __init__(self, url: str | None = None, token: str | None = None):
        self.url, self.token, self._local = url, token, None
        if not url:
            try:
                from sentence_transformers import SentenceTransformer  # type: ignore[import-not-found]
            except ImportError:
                raise NotConfigured("EMBEDDING_MODEL=bge-m3 needs BGE_M3_URL or the sentence-transformers package") from None
            self._local = SentenceTransformer("BAAI/bge-m3")

    @staticmethod
    def _norm(v: list[float]) -> list[float]:
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        return [float(x) / n for x in v]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if self._local is not None:
            return [self._norm(list(v)) for v in self._local.encode(texts, normalize_embeddings=True)]
        out: list[list[float]] = []
        headers = {"authorization": f"Bearer {self.token}"} if self.token else {}
        with httpx.Client(timeout=120, headers=headers) as c:
            for i in range(0, len(texts), 32):
                r = c.post(self.url, json={"inputs": texts[i:i + 32], "normalize": True})
                r.raise_for_status()
                out += [self._norm(v) for v in r.json()]
        return out

    def embed_query(self, text: str) -> list[float]:
        return self.embed_documents([text])[0]


class ModelEmbeddings(Embeddings):
    """Embeddings tagged with the model name and size, which pick the column."""

    def __init__(self, inner: Embeddings, model: str, dims: int):
        self.inner, self.model, self.dims = inner, model, dims

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return self.inner.embed_documents(texts)

    def embed_query(self, text: str) -> list[float]:
        return self.inner.embed_query(text)


class QuotaExceeded(RuntimeError):
    """A provider quota that waiting a minute does not fix (e.g. requests per day)."""


class _Pacer:
    """At most `rpm` calls per minute, shared by all threads (0 = no pacing)."""

    def __init__(self, rpm: float):
        import threading

        self.gap = 60.0 / rpm if rpm > 0 else 0.0
        self.lock = threading.Lock()
        self.next = 0.0

    def wait(self) -> None:
        import time

        if not self.gap:
            return
        with self.lock:
            now = time.monotonic()
            at = max(now, self.next)
            self.next = at + self.gap
        if at > now:
            time.sleep(at - now)


_PACERS: dict[tuple[str, float], _Pacer] = {}


def _retry_delay(e) -> float | None:
    """Seconds Google asks us to wait (RetryInfo.retryDelay, or "retry in Ns" in the message)."""
    details = ((getattr(e, "details", None) or {}).get("error") or {}).get("details") or []
    for d in details:
        if isinstance(d, dict) and str(d.get("@type", "")).endswith("RetryInfo"):
            m = re.match(r"([\d.]+)s", str(d.get("retryDelay", "")))
            if m:
                return float(m.group(1))
    m = re.search(r"retry in ([\d.]+)s", getattr(e, "message", None) or str(e))
    return float(m.group(1)) if m else None


def _quota_text(e, msg: str) -> str:
    """Which quota Google says was hit, its limit and the retry hint, e.g.
    "EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier (limit 1000), retry in 3600s"."""
    details = ((getattr(e, "details", None) or {}).get("error") or {}).get("details") or []
    parts = []
    for d in details:
        if isinstance(d, dict) and str(d.get("@type", "")).endswith("QuotaFailure"):
            for v in d.get("violations") or []:
                qid = v.get("quotaId") or v.get("quotaMetric") or "quota"
                kind = "daily limit" if "PerDay" in qid else "per-minute limit" if "PerMinute" in qid else "limit"
                parts.append(f"{kind} {qid}" + (f" (limit {v['quotaValue']})" if v.get("quotaValue") else ""))
    delay = _retry_delay(e)
    text = ", ".join(parts) or msg.splitlines()[0][:200]
    return text + (f", retry in {delay:.0f}s" if delay is not None else "")


class GeminiEmbeddings(Embeddings):
    """Gemini text embeddings at 1,536 dimensions (fits kb_chunks.embedding).

    gemini-embedding-2 (the default) takes no task_type: following Google's guide, a
    document is sent as "title: none | text: ..." and a question as "task: question
    answering | query: ...", one text per call (a list would be merged into one
    vector), a few calls at a time. gemini-embedding-001 takes task_type
    RETRIEVAL_DOCUMENT / RETRIEVAL_QUERY and up to 100 texts per call. Vectors are
    L2-normalised here (001 needs it below 3,072 dimensions; 2 already is).

    Rate limits: calls are paced to GEMINI_EMBED_RPM per minute (default 90, under the
    free tier's 100). On a 429 the call waits as long as Google asks (up to 2 minutes)
    and tries again; a longer wait (e.g. the daily quota) raises QuotaExceeded.

    Cache: with cache_file (load_kb.py sets one; env GEMINI_EMBED_CACHE), every passage
    vector is appended to a JSON-lines file as soon as it arrives, keyed by the SHA-256
    of model, size and text. A rerun after a quota stop only sends the missing passages,
    so a document larger than a day's quota still finishes over several runs.
    """

    MAX_WAIT = 120.0
    MAX_TRIES = 6
    # a question: a person is waiting, so give up quickly instead of sitting out a quota
    QUERY_MAX_WAIT = 5.0
    QUERY_MAX_TRIES = 2
    QUERY_TIMEOUT_S = 20.0

    def __init__(self, client, model: str = "gemini-embedding-2", dims: int = DIMENSIONS, workers: int = 8,
                 rpm: float | None = None, cache_file: str | None = None):
        import threading

        self.client, self.model, self.dims, self.workers = client, model, dims, workers
        rpm = float(os.environ.get("GEMINI_EMBED_RPM", "90")) if rpm is None else rpm
        self.pacer = _PACERS.setdefault((model, rpm), _Pacer(rpm))
        self.cache_file = cache_file if cache_file is not None else (os.environ.get("GEMINI_EMBED_CACHE") or None)
        self._cache: dict[str, list[float]] | None = None
        self._cache_lock = threading.Lock()

    def _key(self, text: str) -> str:
        return hashlib.sha256(f"{self.model}|{self.dims}|{text}".encode()).hexdigest()

    def _cached(self) -> dict[str, list[float]]:
        if self._cache is None:
            self._cache = {}
            if self.cache_file and os.path.exists(self.cache_file):
                with open(self.cache_file, encoding="utf-8") as f:
                    for line in f:
                        try:
                            row = json.loads(line)
                            self._cache[row["k"]] = row["v"]
                        except (ValueError, KeyError):
                            continue          # a line cut off by an interrupted run
        return self._cache

    def _remember(self, key: str, vec: list[float]) -> None:
        if not self.cache_file:
            return
        with self._cache_lock:
            self._cached()[key] = vec
            os.makedirs(os.path.dirname(os.path.abspath(self.cache_file)), exist_ok=True)
            with open(self.cache_file, "a", encoding="utf-8") as f:
                f.write(json.dumps({"k": key, "v": [float(f"{x:.7g}") for x in vec]}) + "\n")

    @staticmethod
    def _norm(v) -> list[float]:
        v = [float(x) for x in v]
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / n for x in v]

    def _call(self, contents, task_type: str | None, query: bool = False):
        import logging
        import time

        from google.genai import errors, types

        cfg = types.EmbedContentConfig(output_dimensionality=self.dims, **({"task_type": task_type} if task_type else {}))
        if query:
            cfg.http_options = types.HttpOptions(timeout=int(self.QUERY_TIMEOUT_S * 1000),
                                                 retry_options=types.HttpRetryOptions(attempts=1))
        max_wait, max_tries = (self.QUERY_MAX_WAIT, self.QUERY_MAX_TRIES) if query else (self.MAX_WAIT, self.MAX_TRIES)
        for attempt in range(1, max_tries + 1):
            self.pacer.wait()
            try:
                r = self.client.models.embed_content(model=self.model, contents=contents, config=cfg)
                return [self._norm(e.values) for e in r.embeddings]
            except errors.APIError as e:
                from ..ai.client import gemini_error

                msg = gemini_error(e)
                code = getattr(e, "code", None)
                if code in (401, 403) or "API key" in msg or "API_KEY" in msg:
                    raise NotConfigured(f"Gemini refused the request: {msg}") from e
                if code != 429:
                    raise
                delay = _retry_delay(e)
                per_day = "PerDay" in str(getattr(e, "details", "")) or "per day" in msg.lower()
                if per_day or (delay is not None and delay > max_wait) or attempt == max_tries:
                    raise QuotaExceeded(f"Gemini embedding quota reached: {_quota_text(e, msg)}") from e
                wait = delay if delay is not None else min(30.0, max_wait)
                logging.getLogger("greenthread.kb").warning(
                    "Gemini embedding rate limit (try %d of %d), waiting %.0fs: %s", attempt, max_tries, wait,
                    _quota_text(e, msg))
                time.sleep(wait)
        raise QuotaExceeded("Gemini embedding quota reached")  # pragma: no cover

    def _embed(self, texts: list[str], query: bool) -> list[list[float]]:
        import logging

        log = logging.getLogger("greenthread.kb")
        if self.model == "gemini-embedding-001":
            task = "RETRIEVAL_QUERY" if query else "RETRIEVAL_DOCUMENT"
            out: list[list[float]] = []
            for i in range(0, len(texts), 100):
                part = texts[i:i + 100]
                keys = [self._key(task + "|" + t) for t in part]
                cache = self._cached() if self.cache_file and not query else {}
                if all(k in cache for k in keys):
                    out += [cache[k] for k in keys]
                    continue
                vecs = self._call(part, task, query=query)
                if not query:
                    for k, v in zip(keys, vecs):
                        self._remember(k, v)
                out += vecs
            return out
        fmt = (lambda t: f"task: question answering | query: {t}") if query else (lambda t: f"title: none | text: {t}")
        if len(texts) == 1 and query:
            return self._call(fmt(texts[0]), None, query=True)
        import threading
        from concurrent.futures import ThreadPoolExecutor

        cache = self._cached() if self.cache_file else {}
        keys = [self._key(fmt(t)) for t in texts]
        missing = [i for i, k in enumerate(keys) if k not in cache]
        if self.cache_file and len(missing) < len(texts):
            log.info("%d of %d passages already embedded (cache)", len(texts) - len(missing), len(texts))
        done, lock, total = [len(texts) - len(missing)], threading.Lock(), len(texts)

        def one(i: int) -> tuple[int, list[float]]:
            v = self._call(fmt(texts[i]), None)[0]
            self._remember(keys[i], v)               # kept even if a later passage hits the quota
            with lock:
                done[0] += 1
                if done[0] % 50 == 0 or done[0] == total:
                    log.info("embedded %d/%d passages", done[0], total)
            return i, v

        got: dict[int, list[float]] = {}
        if len(missing) == 1:
            got[missing[0]] = one(missing[0])[1]
        elif missing:
            with ThreadPoolExecutor(max_workers=self.workers) as pool:
                got = dict(pool.map(one, missing))
        return [got[i] if i in got else cache[keys[i]] for i in range(len(texts))]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return self._embed(list(texts), query=False)

    def embed_query(self, text: str) -> list[float]:
        return self._embed([text], query=True)[0]


def embeddings_provider() -> str:
    p = (os.environ.get("EMBEDDINGS_PROVIDER") or "gemini").strip().lower()
    if p not in PROVIDERS:
        raise NotConfigured(f"EMBEDDINGS_PROVIDER={p!r} is not supported; use gemini, openai or hashing")
    return p


def get_embeddings(model: str | None = None) -> ModelEmbeddings:
    """The embeddings for EMBEDDINGS_PROVIDER and EMBEDDING_MODEL (or `model`), tagged
    with "provider/model" (recorded on every chunk) and their size (picks the column)."""
    prov = embeddings_provider()
    model = model or os.environ.get("EMBEDDING_MODEL", "").strip() or DEFAULT_MODEL[prov]
    if prov == "hashing":
        dims = DIMENSIONS if model == DEFAULT_MODEL["hashing"] else model_dimensions(model)
        return ModelEmbeddings(HashingEmbeddings(dims), hashing_label(dims), dims)
    dims = model_dimensions(model)
    if dims == BGE_DIMENSIONS:
        return ModelEmbeddings(BgeM3Embeddings(os.environ.get("BGE_M3_URL") or None, os.environ.get("HF_TOKEN") or None),
                               "bge/bge-m3", dims)
    if prov == "gemini":
        if not model.startswith("gemini-"):
            raise NotConfigured(f"EMBEDDING_MODEL {model!r} is not a Gemini model (EMBEDDINGS_PROVIDER=gemini)")
        from ..ai import client as ai

        if not ai.gemini_key() and "gemini" not in ai._clients:
            raise NotConfigured("GEMINI_API_KEY is not set; document search needs embeddings")
        return ModelEmbeddings(GeminiEmbeddings(ai.get_client("gemini"), model, dims), f"gemini/{model}", dims)
    if model.startswith("gemini-"):
        raise NotConfigured(f"EMBEDDING_MODEL {model!r} is a Gemini model; set EMBEDDINGS_PROVIDER=gemini")
    if not os.environ.get("OPENAI_API_KEY"):
        raise NotConfigured("OPENAI_API_KEY is not set; document search needs embeddings")
    from langchain_openai import OpenAIEmbeddings

    return ModelEmbeddings(OpenAIEmbeddings(model=model, dimensions=DIMENSIONS), f"openai/{model}", dims)


def hashing_label(dims: int) -> str:
    return f"hashing/hash-{dims}"


def spec_of(emb: Embeddings) -> tuple[str, int]:
    """("provider/model", dimensions) of an embeddings object."""
    if isinstance(emb, ModelEmbeddings):
        return emb.model, emb.dims
    if isinstance(emb, HashingEmbeddings):
        return hashing_label(emb.size), emb.size
    if isinstance(emb, GeminiEmbeddings):
        return f"gemini/{emb.model}", emb.dims
    return "openai/text-embedding-3-small", DIMENSIONS


# ---------------------------------------------------------------------------
# Loaders
# ---------------------------------------------------------------------------
class _Text(HTMLParser):
    SKIP = {"script", "style", "nav", "footer", "header", "noscript", "svg"}

    def __init__(self):
        super().__init__()
        self.parts: list[str] = []
        self.skip = 0
        self.heading = False

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag in ("h1", "h2", "h3", "h4"):
            self.parts.append("\n" + "#" * int(tag[1]) + " ")     # headings become Markdown for section splitting
            self.heading = True
        elif tag in ("p", "br", "li", "tr", "div", "section"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        elif tag in ("h1", "h2", "h3", "h4"):
            self.parts.append("\n")
            self.heading = False

    def handle_data(self, data):
        if not self.skip:
            # keep a heading on one line
            self.parts.append(data.replace("\n", " ") if self.heading else data)



def html_text(html: str) -> str:
    p = _Text()
    p.feed(html)
    text = "".join(p.parts)
    return re.sub(r"\n\s*\n+", "\n\n", re.sub(r"[ \t]+", " ", text)).strip()


def pdf_outline(reader) -> dict[int, list[tuple[int, str]]]:
    """The PDF's bookmarks as {page number: [(depth, title), ...]}, in reading order."""
    out: dict[int, list[tuple[int, str]]] = {}

    def walk(items, depth):
        for it in items:
            if isinstance(it, list):
                walk(it, depth + 1)
                continue
            try:
                page = reader.get_destination_page_number(it) + 1
            except Exception:  # noqa: BLE001 - broken bookmarks are skipped
                continue
            title = " ".join(str(getattr(it, "title", "") or "").split())
            if title:
                out.setdefault(page, []).append((depth, title))

    try:
        walk(reader.outline, 1)
    except Exception:  # noqa: BLE001 - no usable outline
        return {}
    return out


def load_pdf(data: bytes, source: str) -> list[Document]:
    """One Document per page. When the PDF has an outline, each page carries the
    headings that start on it (metadata["headings"]) and section splitting uses
    them instead of guessing headings from the text."""
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    outline = pdf_outline(reader)
    docs = []
    for i, page in enumerate(reader.pages):
        text = (page.extract_text() or "").strip()
        if text:
            meta = {"source": source, "page": i + 1}
            if outline:
                meta["headings"] = outline.get(i + 1, [])
            docs.append(Document(page_content=text, metadata=meta))
    return docs


def load_text(data: bytes, source: str) -> list[Document]:
    return [Document(page_content=data.decode("utf-8", errors="replace"), metadata={"source": source})]


def load_url(url: str) -> tuple[list[Document], bytes, str]:
    if not url.startswith("https://"):
        raise ValueError("only https:// URLs can be loaded")
    with httpx.Client(follow_redirects=True, timeout=60, headers={"user-agent": "GreenThread-KB/1.0"}) as c:
        r = c.get(url)
        r.raise_for_status()
    if r.status_code != 200 or not r.content.strip():
        # e.g. EUR-Lex answers automated clients with 202 and an empty body
        raise ValueError(f"{url} returned status {r.status_code} with no content; the site may refuse automated "
                         "downloads. Download the document by hand and index the file instead.")
    ctype = r.headers.get("content-type", "").split(";")[0]
    if ctype == "application/pdf" or r.content[:4] == b"%PDF":
        return load_pdf(r.content, url), r.content, "application/pdf"
    return [Document(page_content=html_text(r.text), metadata={"source": url})], r.content, ctype or "text/html"


# ---------------------------------------------------------------------------
# Section splitting
# ---------------------------------------------------------------------------
_HEADINGS = [
    # (pattern, depth); depth decides where a heading sits in the section path
    (re.compile(r"^(?:PART|Part)\s+[IVXLC\d]+\b.{0,100}$"), 1),
    (re.compile(r"^CHAPTER\s+\d{1,2}\b.{0,100}$"), 3),                # arabic chapters sit with "3 Title" headings
    (re.compile(r"^Chapter\s+\d{1,2}(?::\s+.{1,100})?$"), 3),
    (re.compile(r"^CHAPTER\s+[IVXLC]+\b.{0,100}$"), 1),
    (re.compile(r"^Chapter\s+[IVXLC]+(?::\s+.{1,100})?$"), 1),
    (re.compile(r"^ANNEX\s+[IVXLC\d]+\b.{0,100}$"), 1),
    (re.compile(r"^Annex\s+[IVXLC\d]+(?::\s+.{1,100})?$"), 1),
    (re.compile(r"^SECTION\s+[IVXLC\d]+\b.{0,100}$"), 2),
    (re.compile(r"^Section\s+[IVXLC\d]+(?::\s+.{1,100})?$"), 2),
    (re.compile(r"^Article\s+\d+[a-z]?$"), 3),
]
_NUMBERED = re.compile(r"^(\d{1,2}(?:\.\d{1,2}){0,3})\s+([A-Z][^\n]{2,90})$")   # "6.1 Title", not "2. item"
_MARKDOWN = re.compile(r"^(#{1,6})\s+(.{1,120})$")
# contents lines end with a page number ("6.3 Collect activity data 44"), unless the
# number belongs to the title ("5.1 Category 1", "Part 2")
_PAGE_REF = re.compile(r"(?<!category)(?<!part)(?<!article)(?<!scope)(?<!phase)(?<!step)(?<!chapter)(?<!annex)"
                       r"(?<!section)(?<!table)(?<!figure)(?<!level)(?<!tier)(?<!type)(?<!option)\s+\d{1,3}$", re.I)
TOC_HEADINGS = 8                                  # a page with this many headings is a contents page
MIN_SECTION = 200                                 # shorter sections are merged into the next one


def _norm_line(line: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"\d+", "#", line)).strip().lower()


def running_lines(docs: list[Document]) -> set[str]:
    """Page headers and footers: lines among the first or last two of a page that
    repeat (digits ignored) on at least 3 pages."""
    if len(docs) < 5:
        return set()
    seen: dict[str, int] = {}
    for d in docs:
        lines = [ln for ln in d.page_content.split("\n") if ln.strip()]
        for ln in {_norm_line(x) for x in lines[:2] + lines[-2:] if len(x.strip()) <= 80}:
            seen[ln] = seen.get(ln, 0) + 1
    return {ln for ln, n in seen.items() if n >= 3 and ln}


def strip_running(text: str, running: set[str]) -> str:
    if not running:
        return text
    return "\n".join(ln for ln in text.split("\n") if _norm_line(ln) not in running)


def heading_number(title: str) -> str | None:
    m = re.match(r"^(?:CHAPTER\s+|Chapter\s+)?(\d{1,2}(?:\.\d{1,2}){0,3})(?:\s|:|$)", title)
    return m.group(1) if m else None


def detect_headings(text: str) -> list[tuple[int, int, str]]:
    """(offset, depth, title) of lines that look like headings: Markdown headings,
    parts, chapters, annexes, sections, articles and numbered headings such as
    "6.1 Market-based method". An "Article 5" line takes the next line as its name."""
    out = []
    offset = 0
    lines = text.split("\n")
    for i, raw in enumerate(lines):
        line = raw.strip()
        start = offset
        offset += len(raw) + 1
        if not line or len(line) > 120:
            continue
        m = _MARKDOWN.match(line)
        if m:
            out.append((start, len(m.group(1)), m.group(2).strip()))
            continue
        for pat, depth in _HEADINGS:
            if pat.match(line):
                title = line
                if depth == 3 and i + 1 < len(lines) and 0 < len(lines[i + 1].strip()) <= 120:
                    title = f"{line} {lines[i + 1].strip()}"
                out.append((start, depth, title))
                break
        else:
            m = _NUMBERED.match(line)
            if (m and not line.endswith((".", ",", ";")) and not re.match(r"^\d{4}\b", line)
                    and not _PAGE_REF.search(line) and "  " not in line):
                out.append((start, 3 + m.group(1).count("."), " ".join(line.split())))
    return [] if len(out) >= TOC_HEADINGS else out


def _locate(text: str, title: str) -> int:
    """Offset of an outline title in its page's text (whitespace-insensitive), or 0."""
    words = [re.escape(w) for w in title.split()[:8]]
    if not words:
        return 0
    m = re.search(r"\s+".join(words), text, re.I)
    return m.start() if m else 0


def split_sections(docs: list[Document], root: str | None = None) -> list[Document]:
    """Split by section, then split any section over 1,500 characters with a
    150-character overlap. Every piece keeps section_title and section_path
    (e.g. "Scope 2 Guidance > 6 Accounting > 6.1 Market-based method")."""
    use_outline = any("headings" in d.metadata for d in docs)
    running = running_lines(docs)
    docs = [Document(page_content=strip_running(d.page_content, running), metadata=d.metadata) for d in docs]
    stack: list[tuple[int, str]] = []
    seen_tops: set[str] = set()
    sections: list[dict] = []
    current = {"title": None, "path": [], "parts": [], "page": None, "meta": {}}

    def close():
        text = "\n".join(current["parts"]).strip()
        if text:
            sections.append({**current, "text": text})

    for d in docs:
        text = d.page_content
        if use_outline:
            marks = sorted(((_locate(text, t), depth, t) for depth, t in d.metadata.get("headings", [])), key=lambda x: x[0])
        else:
            marks = detect_headings(text)
        pos = 0
        page = d.metadata.get("page")
        base = {k: v for k, v in d.metadata.items() if k in ("source",)}
        for off, depth, title in marks:
            if off > pos:
                current["parts"].append(text[pos:off])
                current["page"] = current["page"] or page
            close()
            num = heading_number(title)
            if num and stack and heading_number(stack[-1][1]) == num:
                continue                    # the same heading again
            if num and re.match(r"^chapter\s", title, re.I) and num in seen_tops:
                continue                    # a chapter running header for a chapter already under way
            if num:
                seen_tops.add(num.split(".")[0])
            while stack and (stack[-1][0] >= depth or
                             (num and heading_number(stack[-1][1]) and not num.startswith(heading_number(stack[-1][1]) + "."))):
                stack.pop()
            stack.append((depth, title))
            current = {"title": title, "path": [t for _, t in stack], "parts": [], "page": page, "meta": base}
            pos = off
        if pos < len(text):
            current["parts"].append(text[pos:])
            current["page"] = current["page"] or page
            current["meta"] = current["meta"] or base
    close()

    # a heading followed straight by a sub-heading leaves a tiny section: fold it forward
    merged: list[dict] = []
    carry = ""
    for sec in sections:
        text = (carry + "\n" + sec["text"]).strip() if carry else sec["text"]
        if len(text) < MIN_SECTION and sec is not sections[-1]:
            carry = text
            continue
        merged.append({**sec, "text": text})
        carry = ""
    sections = merged

    splitter = RecursiveCharacterTextSplitter(chunk_size=CHUNK_SIZE, chunk_overlap=CHUNK_OVERLAP)
    out = []
    for sec in sections:
        path = " > ".join([p for p in [root, *sec["path"]] if p])
        pieces = splitter.split_text(sec["text"]) if len(sec["text"]) > CHUNK_SIZE else [sec["text"]]
        # a heading line split off on its own joins the piece after it
        joined: list[str] = []
        for piece in pieces:
            if joined and len(joined[-1]) < MIN_SECTION:
                joined[-1] = joined[-1] + "\n" + piece
            else:
                joined.append(piece)
        pieces = joined
        for piece in pieces:
            if piece.strip():
                meta = {**sec["meta"], "section_title": sec["title"], "section_path": path or None}
                if sec["page"]:
                    meta["page"] = sec["page"]
                out.append(Document(page_content=piece.strip(), metadata=meta))
    return out


def split(docs: list[Document]) -> list[Document]:
    """Kept for callers from plan 2: section splitting without a root title."""
    return split_sections(docs)


def embedding_text(content: str, section_path: str | None) -> str:
    """What is embedded: the section path gives short pieces their context."""
    return f"{section_path}\n\n{content}" if section_path else content


# ---------------------------------------------------------------------------
# Vector store
# ---------------------------------------------------------------------------
class PgVectorStore(VectorStore):
    """LangChain vector store over kb_chunks / match_chunks().

    add_documents() needs the service connection (users cannot write chunks).
    Searches run as `user` (JWT claims) when given, so RLS limits results to
    shared documents and the user's own factories. The embeddings' size picks the
    column (1,536 = embedding, 1,024 = embedding_bge) and their "provider/model" label
    limits the search to chunks embedded with the same model.
    """

    COLUMNS = ["id", "document_id", "chunk_index", "content", "metadata", "title", "source_url", "doc_type", "factory_id",
               "similarity", "section_title", "section_path", "source", "year", "topic"]

    def __init__(self, conn, embeddings: Embeddings, factory_id: str | None = None, user: dict | None = None):
        self.conn = conn
        self._embeddings = embeddings
        self.factory_id = factory_id
        self.user = user

    @property
    def embeddings(self) -> Embeddings:
        return self._embeddings

    def add_texts(self, texts: Iterable[str], metadatas: list[dict] | None = None, *, document_id: str,
                  factory_id: str | None, start_index: int = 0, **kwargs) -> list[str]:
        texts = list(texts)
        metadatas = metadatas or [{} for _ in texts]
        model, dims = spec_of(self._embeddings)
        col = column_for(dims)
        vectors = self._embeddings.embed_documents(
            [embedding_text(t, m.get("section_path")) for t, m in zip(texts, metadatas)])
        rows = []
        for i, (t, m, v) in enumerate(zip(texts, metadatas, vectors)):
            extra = {k: v2 for k, v2 in m.items()
                     if k not in ("section_title", "section_path", "source", "year", "topic", "headings")}
            rows.append((document_id, factory_id, start_index + i, t, json.dumps(extra, default=str), vector_literal(v, dims),
                         model, m.get("section_title"), m.get("section_path"), m.get("source"), m.get("year"),
                         list(m.get("topic") or [])))
        with self.conn.cursor() as cur:
            cur.executemany(
                f"""insert into public.kb_chunks (document_id, factory_id, chunk_index, content, metadata, {col},
                                                  embedding_model, section_title, section_path, source, year, topic)
                    values (%s, %s, %s, %s, %s::jsonb, %s::extensions.vector, %s, %s, %s, %s, %s, %s)""", rows)
        return [f"{document_id}:{start_index + i}" for i in range(len(rows))]

    def similarity_search_with_score(self, query: str, k: int = MAX_K, topics: list[str] | None = None,
                                     **kwargs) -> list[tuple[Document, float]]:
        model, dims = spec_of(self._embeddings)
        vec = vector_literal(self._embeddings.embed_query(query), dims)
        # only chunks embedded with the query's model: vectors from different models are not comparable
        sql = "select * from public.match_chunks(%s::extensions.vector, %s, %s, %s::text[], %s)"
        args = (vec, self.factory_id, min(k, MAX_K), list(topics) if topics else None, model)
        if self.user:
            with as_user(self.conn, self.user):
                rows = self.conn.execute(sql, args).fetchall()
        else:
            rows = self.conn.execute(sql, args).fetchall()
        out = []
        for r in rows:
            r = r if isinstance(r, dict) else dict(zip(self.COLUMNS, r))
            meta = {**(r["metadata"] or {}), "chunk_id": r["id"], "document_id": str(r["document_id"]),
                    "chunk_index": r["chunk_index"], "title": r["title"], "source_url": r["source_url"],
                    "doc_type": r["doc_type"], "shared": r["factory_id"] is None, "section_title": r["section_title"],
                    "section_path": r["section_path"], "source": r["source"], "year": r["year"],
                    "topic": list(r["topic"] or [])}
            out.append((Document(page_content=r["content"], metadata=meta), float(r["similarity"])))
        return out

    def similarity_search(self, query: str, k: int = MAX_K, **kwargs) -> list[Document]:
        return [d for d, _ in self.similarity_search_with_score(query, k, **kwargs)]

    @classmethod
    def from_texts(cls, texts, embedding, metadatas=None, **kwargs):  # pragma: no cover - not used
        raise NotImplementedError("use index_document()")


def chunk_rows(docs: list[Document], *, title: str, doc_type: str, topics: list[str] | None, source: str | None,
               year: int | None) -> list[Document]:
    """Section chunks with their tags (topic, source, year)."""
    chunks = split_sections(docs, root=title)
    for c in chunks:
        c.metadata.update({"source": source, "year": year,
                           "topic": topic_tags.chunk_topics(f"{c.metadata.get('section_path') or ''}\n{c.page_content}",
                                                            topics, doc_type)})
    return chunks


def index_document(conn, *, factory_id: str | None, title: str, doc_type: str, language: str, source_url: str | None,
                   docs: list[Document], storage_path: str | None, uploaded_by: str | None,
                   embeddings: Embeddings | None = None, topics: list[str] | None = None, source: str | None = None,
                   year: int | None = None, version: str | None = None, document_id: str | None = None) -> dict:
    """Create (or, with document_id, re-chunk) the kb_documents row, split by section,
    tag, embed and store the chunks (service connection)."""
    embeddings = embeddings or get_embeddings()
    topics = [t for t in (topics or []) if t in topic_tags.TOPICS]
    if document_id:
        conn.execute("delete from public.kb_chunks where document_id = %s", (document_id,))
        conn.execute("""update public.kb_documents set status = 'indexing', title = %s, doc_type = %s, topics = %s, year = %s,
                               version = %s, source_url = coalesce(%s, source_url), error = null where id = %s""",
                     (title, doc_type, topics, year, version, source_url, document_id))
        doc_id = document_id
    else:
        row = conn.execute(
            """insert into public.kb_documents (factory_id, title, source_url, doc_type, language, storage_path, uploaded_by,
                                                topics, year, version)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) returning id::text as id""",
            (factory_id, title, source_url, doc_type, language, storage_path, uploaded_by, topics, year, version)).fetchone()
        doc_id = row["id"] if isinstance(row, dict) else row[0]
    chunks = chunk_rows(docs, title=title, doc_type=doc_type, topics=topics, source=source or _default_source(source_url),
                        year=year)
    if not chunks:
        conn.execute("update public.kb_documents set status = 'failed', error = 'no text could be extracted' where id = %s",
                     (doc_id,))
        return {"document_id": doc_id, "status": "failed", "chunks": 0, "error": "no text could be extracted"}
    import logging

    rpm = getattr(getattr(embeddings, "inner", None), "pacer", None)
    minutes = f", about {max(1, round(len(chunks) * rpm.gap / 60))} min" if rpm is not None and rpm.gap else ""
    logging.getLogger("greenthread.kb").info("%s: %d passages to embed%s", title, len(chunks), minutes)
    store = PgVectorStore(conn, embeddings)
    keep = ("page", "source", "section_title", "section_path", "year", "topic")
    metas = [{k: v for k, v in c.metadata.items() if k in keep} for c in chunks]
    store.add_texts([c.page_content for c in chunks], metas, document_id=doc_id, factory_id=factory_id)
    conn.execute("update public.kb_documents set status = 'ready', chunk_count = %s where id = %s", (len(chunks), doc_id))
    return {"document_id": doc_id, "status": "ready", "chunks": len(chunks),
            "sections": len({c.metadata.get("section_path") for c in chunks})}


def _default_source(url: str | None) -> str | None:
    """Publisher name from the URL's host when none is given (e.g. ghgprotocol.org)."""
    if not url:
        return None
    host = re.sub(r"^https?://", "", url).split("/")[0]
    return host.removeprefix("www.") or None
