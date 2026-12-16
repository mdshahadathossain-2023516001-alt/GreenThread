"""An offline stand-in for google.genai.Client: models.generate_content,
models.embed_content and the Batch API (batches.create / batches.get), scripted per
test. Replies are built from the SDK's own response types, so the parsing in
app/ai/client.py is tested against the real shapes. Records every request. No
network, no key."""
from __future__ import annotations

import itertools
import json

from google.genai import types

from app.assistant.store import HashingEmbeddings

_ids = itertools.count(1)


def usage(prompt=1000, out=200, thoughts=0, cached=0):
    return types.GenerateContentResponseUsageMetadata(prompt_token_count=prompt, candidates_token_count=out,
                                                      thoughts_token_count=thoughts, cached_content_token_count=cached)


def response(body, finish="STOP", u=None, block_reason=None):
    """A GenerateContentResponse with one candidate (none when the prompt was blocked)."""
    text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
    if block_reason:
        return types.GenerateContentResponse(prompt_feedback=types.GenerateContentResponsePromptFeedback(
            block_reason=block_reason), usage_metadata=u or usage(out=0), response_id=f"resp_{next(_ids)}")
    cand = types.Candidate(content=types.Content(role="model", parts=[
        types.Part(text="(thinking)", thought=True), types.Part(text=text)]), finish_reason=finish)
    return types.GenerateContentResponse(candidates=[cand], usage_metadata=u or usage(), response_id=f"resp_{next(_ids)}")


def system_of(call: dict) -> str:
    cfg = call["config"]
    return cfg.system_instruction or "" if cfg is not None else ""


def task_of(call: dict) -> str:
    system = system_of(call)
    if system.startswith("You read utility bills"):
        return "bill_extraction"
    if system.startswith("You write the plain-language summary"):
        return "passport_writer"
    if system.startswith("You answer questions about emissions-reporting"):
        return "standards_qa"
    return "topic"


DEFAULTS = {
    "standards_qa": {"answer": "Not found in the knowledge base.", "citations": [], "found": False},
    "topic": {"topics": []},
}


class Models:
    def __init__(self, owner):
        self.owner = owner

    def generate_content(self, *, model, contents, config=None):
        call = {"model": model, "contents": contents, "config": config}
        self.owner.calls.append(call)
        out = self.owner.script(call) if self.owner.script else DEFAULTS.get(task_of(call))
        if out is None:
            raise AssertionError(f"no scripted reply for {task_of(call)}")
        return out if isinstance(out, types.GenerateContentResponse) else response(out)

    def embed_content(self, *, model, contents, config=None):
        self.owner.embed_calls.append({"model": model, "contents": contents, "config": config})
        if self.owner.embed_errors:
            raise self.owner.embed_errors.pop(0)
        if model == "gemini-embedding-2" and isinstance(contents, list):
            raise AssertionError("gemini-embedding-2 merges a list into one vector: send one text per call")
        texts = contents if isinstance(contents, list) else [contents]
        dims = config.output_dimensionality if config is not None and config.output_dimensionality else 3072
        # word-hash vectors, deliberately not normalised: the caller must normalise
        vecs = [[x * 3.0 for x in v] for v in HashingEmbeddings(dims).embed_documents(texts)]
        return types.EmbedContentResponse(embeddings=[types.ContentEmbedding(values=v) for v in vecs])


class Batches:
    def __init__(self, owner):
        self.owner = owner
        self.created: dict[str, dict] = {}
        self.state: dict[str, str] = {}
        self.fail_create: Exception | None = None

    def create(self, *, model, src, config=None):
        if self.fail_create is not None:
            raise self.fail_create
        name = f"batches/{next(_ids)}"
        self.created[name] = {"model": model, "src": list(src), "config": config}
        self.state[name] = "JOB_STATE_PENDING"
        return types.BatchJob(name=name, state="JOB_STATE_PENDING", model=model)

    def get(self, *, name):
        state = self.state[name]
        job = types.BatchJob(name=name, state=state)
        if state in ("JOB_STATE_SUCCEEDED", "JOB_STATE_PARTIALLY_SUCCEEDED"):
            out = []
            for r in self.created[name]["src"]:
                kind, body = self.owner.batch_script(r)
                meta = dict(r.metadata or {}) if not self.owner.drop_batch_keys else None
                if kind == "succeeded":
                    out.append(types.InlinedResponse(response=response(body), metadata=meta))
                else:
                    out.append(types.InlinedResponse(error=types.JobError(code=13, message="internal"), metadata=meta))
            job.dest = types.BatchJobDestination(inlined_responses=out)
        return job


class FakeGemini:
    def __init__(self, script=None):
        self.script = script
        self.batch_script = None
        self.drop_batch_keys = False
        self.calls: list[dict] = []
        self.embed_calls: list[dict] = []
        self.embed_errors: list[Exception] = []          # raised, in order, before the next embed calls succeed
        self.models = Models(self)
        self.batches = Batches(self)

    def tasks(self) -> list[str]:
        return [task_of(c) for c in self.calls]
