"""Knowledge base: load, split, embed and store documents; retrieve passages.

Load   PDF (pypdf, one Document per page), web page (httpx + HTML text), plain text
Split  RecursiveCharacterTextSplitter, 1,000 characters, 150 overlap
Embed  OpenAI text-embedding-3-small, 1,536 dimensions (matches kb_chunks.embedding)
Store  PgVectorStore, a LangChain VectorStore over Supabase pgvector (kb_chunks);
       writes use the service connection, searches run as the asking user
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import re
from collections.abc import Iterable
from html.parser import HTMLParser

import httpx
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.vectorstores import VectorStore
from langchain_text_splitters import RecursiveCharacterTextSplitter

from ..config import get_settings
from .auth import as_user

DIMENSIONS = 1536
CHUNK_SIZE, CHUNK_OVERLAP = 1000, 150


class NotConfigured(RuntimeError):
    pass


def vector_literal(v: list[float]) -> str:
    """pgvector text form; avoids depending on the type's schema being on the search path."""
    if len(v) != DIMENSIONS:
        raise ValueError(f"embedding has {len(v)} dimensions, expected {DIMENSIONS}")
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


def get_embeddings() -> Embeddings:
    s = get_settings()
    if s.embeddings_provider == "hashing":
        return HashingEmbeddings()
    import os

    if not os.environ.get("OPENAI_API_KEY"):
        raise NotConfigured("OPENAI_API_KEY is not set; document search needs embeddings")
    from langchain_openai import OpenAIEmbeddings

    return OpenAIEmbeddings(model=s.embedding_model, dimensions=DIMENSIONS)


# ---------------------------------------------------------------------------
# Loaders
# ---------------------------------------------------------------------------
class _Text(HTMLParser):
    SKIP = {"script", "style", "nav", "footer", "header", "noscript", "svg"}

    def __init__(self):
        super().__init__()
        self.parts: list[str] = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag in ("p", "br", "li", "h1", "h2", "h3", "h4", "tr", "div", "section"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def html_text(html: str) -> str:
    p = _Text()
    p.feed(html)
    text = "".join(p.parts)
    return re.sub(r"\n\s*\n+", "\n\n", re.sub(r"[ \t]+", " ", text)).strip()


def load_pdf(data: bytes, source: str) -> list[Document]:
    from pypdf import PdfReader

    docs = []
    for i, page in enumerate(PdfReader(io.BytesIO(data)).pages):
        text = (page.extract_text() or "").strip()
        if text:
            docs.append(Document(page_content=text, metadata={"source": source, "page": i + 1}))
    return docs


def load_text(data: bytes, source: str) -> list[Document]:
    return [Document(page_content=data.decode("utf-8", errors="replace"), metadata={"source": source})]


def load_url(url: str) -> tuple[list[Document], bytes, str]:
    if not url.startswith("https://"):
        raise ValueError("only https:// URLs can be loaded")
    with httpx.Client(follow_redirects=True, timeout=60, headers={"user-agent": "GreenThread-KB/1.0"}) as c:
        r = c.get(url)
        r.raise_for_status()
    ctype = r.headers.get("content-type", "").split(";")[0]
    if ctype == "application/pdf" or r.content[:4] == b"%PDF":
        return load_pdf(r.content, url), r.content, "application/pdf"
    return [Document(page_content=html_text(r.text), metadata={"source": url})], r.content, ctype or "text/html"


def split(docs: list[Document]) -> list[Document]:
    splitter = RecursiveCharacterTextSplitter(chunk_size=CHUNK_SIZE, chunk_overlap=CHUNK_OVERLAP)
    return [d for d in splitter.split_documents(docs) if d.page_content.strip()]


# ---------------------------------------------------------------------------
# Vector store
# ---------------------------------------------------------------------------
class PgVectorStore(VectorStore):
    """LangChain vector store over kb_chunks / match_chunks().

    add_documents() needs the service connection (users cannot write chunks).
    Searches run as `user` (JWT claims) when given, so RLS limits results to
    shared documents and the user's own factories.
    """

    def __init__(self, conn, embeddings: Embeddings, factory_id: str | None = None, user: dict | None = None):
        self.conn = conn
        self._embeddings = embeddings
        self.factory_id = factory_id
        self.user = user

    @property
    def embeddings(self) -> Embeddings:
        return self._embeddings

    def add_texts(self, texts: Iterable[str], metadatas: list[dict] | None = None, *, document_id: str,
                  factory_id: str | None, **kwargs) -> list[str]:
        texts = list(texts)
        metadatas = metadatas or [{} for _ in texts]
        vectors = self._embeddings.embed_documents(texts)
        rows = [(document_id, factory_id, i, t, json.dumps(m, default=str), vector_literal(v))
                for i, (t, m, v) in enumerate(zip(texts, metadatas, vectors))]
        with self.conn.cursor() as cur:
            cur.executemany(
                """insert into public.kb_chunks (document_id, factory_id, chunk_index, content, metadata, embedding)
                   values (%s, %s, %s, %s, %s::jsonb, %s::extensions.vector)""", rows)
        return [f"{document_id}:{i}" for i in range(len(rows))]

    def similarity_search_with_score(self, query: str, k: int = 6, **kwargs) -> list[tuple[Document, float]]:
        vec = vector_literal(self._embeddings.embed_query(query))
        sql = "select * from public.match_chunks(%s::extensions.vector, %s, %s)"
        if self.user:
            with as_user(self.conn, self.user):
                rows = self.conn.execute(sql, (vec, self.factory_id, k)).fetchall()
        else:
            rows = self.conn.execute(sql, (vec, self.factory_id, k)).fetchall()
        out = []
        for r in rows:
            r = r if isinstance(r, dict) else dict(zip(["id", "document_id", "chunk_index", "content", "metadata", "title",
                                                         "source_url", "doc_type", "factory_id", "similarity"], r))
            meta = {**(r["metadata"] or {}), "chunk_id": r["id"], "document_id": str(r["document_id"]),
                    "chunk_index": r["chunk_index"], "title": r["title"], "source_url": r["source_url"],
                    "doc_type": r["doc_type"], "shared": r["factory_id"] is None}
            out.append((Document(page_content=r["content"], metadata=meta), float(r["similarity"])))
        return out

    def similarity_search(self, query: str, k: int = 6, **kwargs) -> list[Document]:
        return [d for d, _ in self.similarity_search_with_score(query, k)]

    @classmethod
    def from_texts(cls, texts, embedding, metadatas=None, **kwargs):  # pragma: no cover - not used
        raise NotImplementedError("use index_document()")


def index_document(conn, *, factory_id: str | None, title: str, doc_type: str, language: str, source_url: str | None,
                   docs: list[Document], storage_path: str | None, uploaded_by: str | None,
                   embeddings: Embeddings | None = None) -> dict:
    """Create the kb_documents row, split, embed and store the chunks (service connection)."""
    embeddings = embeddings or get_embeddings()
    doc_id = conn.execute(
        """insert into public.kb_documents (factory_id, title, source_url, doc_type, language, storage_path, uploaded_by)
           values (%s, %s, %s, %s, %s, %s, %s) returning id::text as id""",
        (factory_id, title, source_url, doc_type, language, storage_path, uploaded_by)).fetchone()
    doc_id = doc_id["id"] if isinstance(doc_id, dict) else doc_id[0]
    chunks = split(docs)
    if not chunks:
        conn.execute("update public.kb_documents set status = 'failed', error = 'no text could be extracted' where id = %s",
                     (doc_id,))
        return {"document_id": doc_id, "status": "failed", "chunks": 0, "error": "no text could be extracted"}
    store = PgVectorStore(conn, embeddings)
    metas = [{k: v for k, v in c.metadata.items() if k in ("page", "source")} for c in chunks]
    store.add_texts([c.page_content for c in chunks], metas, document_id=doc_id, factory_id=factory_id)
    conn.execute("update public.kb_documents set status = 'ready', chunk_count = %s where id = %s", (len(chunks), doc_id))
    return {"document_id": doc_id, "status": "ready", "chunks": len(chunks)}
