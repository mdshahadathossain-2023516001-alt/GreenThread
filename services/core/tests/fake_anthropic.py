"""An offline stand-in for anthropic.Anthropic: messages.create and the Message
Batches API, scripted per test. Records every request so tests can check model
routing, schemas and cache markers. No network, no key."""
from __future__ import annotations

import itertools
import json
from types import SimpleNamespace

_ids = itertools.count(1)


def usage(inp=1000, out=200, read=0, write=0):
    return SimpleNamespace(input_tokens=inp, output_tokens=out, cache_read_input_tokens=read, cache_creation_input_tokens=write)


def message(body, stop_reason="end_turn", u=None):
    text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
    return SimpleNamespace(id=f"msg_{next(_ids)}", content=[SimpleNamespace(type="text", text=text)], stop_reason=stop_reason,
                           usage=u or usage())


def task_of(params: dict) -> str:
    system = params["system"][0]["text"]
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


class Messages:
    def __init__(self, owner):
        self.owner = owner
        self.batches = Batches(owner)

    def create(self, **params):
        self.owner.calls.append(params)
        out = self.owner.script(params) if self.owner.script else DEFAULTS.get(task_of(params))
        if out is None:
            raise AssertionError(f"no scripted reply for {task_of(params)}")
        return out if isinstance(out, SimpleNamespace) else message(out)


class Batches:
    def __init__(self, owner):
        self.owner = owner
        self.created: dict[str, list] = {}
        self.status: dict[str, str] = {}

    def create(self, requests):
        bid = f"msgbatch_{next(_ids)}"
        self.created[bid] = list(requests)
        self.status[bid] = "in_progress"
        return SimpleNamespace(id=bid, processing_status="in_progress")

    def retrieve(self, bid):
        return SimpleNamespace(id=bid, processing_status=self.status[bid])

    def results(self, bid):
        for r in self.created[bid]:
            kind, body = self.owner.batch_script(r)
            if kind == "succeeded":
                res = SimpleNamespace(type="succeeded", message=message(body))
            else:
                res = SimpleNamespace(type=kind, error=SimpleNamespace(error=SimpleNamespace(type="api_error")))
            yield SimpleNamespace(custom_id=r["custom_id"], result=res)


class FakeAnthropic:
    def __init__(self, script=None):
        self.script = script
        self.batch_script = None
        self.calls: list[dict] = []
        self.messages = Messages(self)

    def tasks(self) -> list[str]:
        return [task_of(c) for c in self.calls]
