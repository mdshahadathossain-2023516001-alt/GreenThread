"""One way to call a model for a task, with the plan-3 cost controls, on Gemini
(LLM_PROVIDER=gemini, the default) or Claude (LLM_PROVIDER=anthropic):

* model routing        models.model_for(task): a fast model for bills and topics, a
                       stronger one for passport text, standards answers, the assistant
* structured outputs   the task's JSON schema (Claude: output_config.format; Gemini:
                       response_json_schema); the reply is validated with Pydantic and
                       retried once on failure
* prompt caching       Claude: the static system blocks end with a cache_control marker.
                       Gemini 4 models have implicit caching only: the same static system
                       instruction goes first in every request, so a repeated prefix of
                       4,096+ tokens is billed at the cached rate with no setup call
* multimodal input     a bill's PDF or image is sent as a document/image block (Claude)
                       or an inline_data part with its MIME type (Gemini)
* budget guard         a factory past its monthly limit gets BudgetExceeded and
                       no call is made
* usage log            every call (and every blocked or cached one) is written to
                       ai_usage with its tokens and cost (Gemini prices: ai_model_prices)

Credentials: GEMINI_API_KEY for Gemini; ANTHROPIC_API_KEY (or `ant auth login` in
development) for Claude.
"""
from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass, field
from decimal import Decimal

import httpx
from pydantic import BaseModel, ValidationError

from ..config import get_settings
from .models import cost_usd, fallback_for, model_for, provider
from .schemas import api_schema

log = logging.getLogger("greenthread.ai")


class AIError(RuntimeError):
    code = "ai_error"


class NotConfigured(AIError):
    code = "ai_not_configured"


class BudgetExceeded(AIError):
    code = "ai_budget_exceeded"


class InvalidOutput(AIError):
    code = "ai_invalid_output"


class Refused(AIError):
    code = "ai_refused"


class Busy(AIError):
    """The provider is overloaded, rate-limited, unreachable or too slow to answer."""
    code = "ai_busy"


def _transport_errors() -> tuple[type[BaseException], ...]:
    """Timeouts and lost connections. google-genai sends through httpx2 when it is
    installed, whose exceptions are not httpx's."""
    out: list[type[BaseException]] = [httpx.TransportError, TimeoutError]       # TimeoutException is a TransportError
    try:
        import httpx2

        out.append(httpx2.TransportError)
    except ImportError:
        pass
    return tuple(out)


TRANSPORT_ERRORS = _transport_errors()
BUSY_CODES = {408, 429, 500, 502, 503, 504}
MIN_CALL_S = 10.0       # with less time than this left, a call is not worth starting (Google's shortest deadline)


def is_busy(e: BaseException | None) -> bool:
    """True when an exception (or one it was raised from) means "try later or elsewhere"."""
    seen: set[int] = set()
    while e is not None and id(e) not in seen:
        seen.add(id(e))
        if isinstance(e, (Busy, *TRANSPORT_ERRORS)):
            return True
        if (getattr(e, "code", None) or getattr(e, "status_code", None)) in BUSY_CODES:
            return True
        if type(e).__name__ in ("GoogleTimeoutError", "GoogleConnectionError", "GoogleRateLimitError"):
            return True
        e = e.__cause__ or e.__context__
    return False


def time_for_call(timeout: float, deadline: float | None) -> float:
    """Seconds one call may take: `timeout`, or what is left before `deadline`
    (time.monotonic()). Raises Busy when too little is left."""
    if deadline is None:
        return timeout
    left = deadline - time.monotonic()
    if left < MIN_CALL_S:
        raise Busy("the AI service did not answer in time")
    return min(timeout, left)


KEY_ENV = {"gemini": "GEMINI_API_KEY", "anthropic": "ANTHROPIC_API_KEY"}
_clients: dict[str, object] = {}


def gemini_key() -> str:
    return os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""


def configured(prov: str | None = None) -> bool:
    """True when the provider's API key is set."""
    prov = prov or provider()
    return bool(gemini_key()) if prov == "gemini" else bool(os.environ.get("ANTHROPIC_API_KEY"))


def get_client(prov: str | None = None):
    """The provider's client, created once. Raises NotConfigured without credentials."""
    prov = prov or provider()
    if prov not in _clients:
        if prov == "gemini":
            key = gemini_key()
            if not key:
                raise NotConfigured("GEMINI_API_KEY is not set")
            try:
                from google import genai
                from google.genai import types

                _clients[prov] = genai.Client(
                    api_key=key, http_options=types.HttpOptions(timeout=120_000,
                                                                retry_options=types.HttpRetryOptions(attempts=3)))
            except NotConfigured:
                raise
            except Exception as e:  # noqa: BLE001 - missing package or bad options
                raise NotConfigured(f"the Gemini client could not be created: {e}") from e
        else:
            try:
                import anthropic

                _clients[prov] = anthropic.Anthropic(max_retries=2, timeout=120)
            except Exception as e:  # noqa: BLE001 - missing package or credentials
                raise NotConfigured(f"the Anthropic client could not be created: {e}") from e
    return _clients[prov]


def set_client(client, prov: str | None = None) -> None:
    """Swap a provider's client (tests use offline fakes). With client None, drop all
    clients. Without prov, an object with .messages is taken as Anthropic's, else Gemini's."""
    if client is None:
        if prov:
            _clients.pop(prov, None)
        else:
            _clients.clear()
        return
    _clients[prov or ("anthropic" if hasattr(client, "messages") else "gemini")] = client


# ---------------------------------------------------------------------------
# Budget and usage
# ---------------------------------------------------------------------------
def monthly_limit(conn, factory_id: str) -> Decimal:
    row = conn.execute("select monthly_limit_usd from public.ai_budgets where factory_id = %s", (factory_id,)).fetchone()
    if row:
        return Decimal(str(row["monthly_limit_usd"] if isinstance(row, dict) else row[0]))
    return Decimal(str(get_settings().ai_monthly_budget_usd))


def spend(conn, factory_id: str) -> Decimal:
    row = conn.execute("select public.ai_spend(%s) as s", (factory_id,)).fetchone()
    return Decimal(str(row["s"] if isinstance(row, dict) else row[0]))


def log_usage(conn, *, task: str, model: str, outcome: str, factory_id: str | None = None, user_id: str | None = None,
              usage=None, batch: bool = False, cached_result: bool = False, ref: str | None = None,
              request_id: str | None = None) -> float:
    """Write one ai_usage row (service connection) and return its cost."""
    def n(name):
        v = getattr(usage, name, None) if usage is not None and not isinstance(usage, dict) else (usage or {}).get(name)
        return int(v or 0)

    tin, tout, tread, twrite = (n("input_tokens"), n("output_tokens"), n("cache_read_input_tokens"),
                                n("cache_creation_input_tokens"))
    cost = 0.0 if cached_result else cost_usd(model, tin, tout, tread, twrite, batch, conn=conn)
    conn.execute(
        """insert into public.ai_usage (factory_id, user_id, task, model, input_tokens, output_tokens, cache_read_tokens,
                                        cache_write_tokens, cost_usd, batch, cached_result, outcome, ref, request_id)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (factory_id, user_id, task, model, tin, tout, tread, twrite, cost, batch, cached_result, outcome, ref, request_id))
    return cost


def check_budget(conn, factory_id: str | None, *, task: str, model: str, user_id: str | None = None,
                 ref: str | None = None) -> None:
    """Raise BudgetExceeded (and log the blocked call) when the factory's month is spent."""
    if not factory_id:
        return
    limit, spent = monthly_limit(conn, factory_id), spend(conn, factory_id)
    if spent >= limit:
        log_usage(conn, task=task, model=model, outcome="budget_blocked", factory_id=factory_id, user_id=user_id, ref=ref)
        raise BudgetExceeded(f"this factory's AI budget for the month (USD {limit}) is used up (USD {spent:.2f} spent)")


# ---------------------------------------------------------------------------
# Requests
# ---------------------------------------------------------------------------
def system_blocks(*texts: str) -> list[dict]:
    """Static system text as blocks; the last one carries the Claude cache marker, so the
    whole static prefix is cached (5-minute TTL) and later calls read it at ~0.1x.
    Gemini gets the same text, joined, as its system instruction."""
    blocks = [{"type": "text", "text": t} for t in texts if t]
    if blocks:
        blocks[-1]["cache_control"] = {"type": "ephemeral"}
    return blocks


@dataclass
class Request:
    task: str
    system: list[dict]
    content: list[dict] | str
    schema: type[BaseModel]
    max_tokens: int = 4096
    effort: str = "medium"
    # for answers a person is waiting for: seconds per call (then the fallback model is
    # tried) and the time.monotonic() by which everything must be done
    timeout: float | None = None
    deadline: float | None = None
    used_model: str | None = field(default=None, init=False)       # the model that gave the accepted answer

    def params(self, messages: list[dict] | None = None) -> dict:
        """Messages API parameters (also used as a Message Batches request)."""
        return {"model": model_for(self.task, "anthropic"), "max_tokens": self.max_tokens, "system": self.system,
                "messages": messages or [{"role": "user", "content": self.content}],
                "output_config": {"effort": self.effort,
                                  "format": {"type": "json_schema", "schema": api_schema(self.schema)}}}


@dataclass
class Reply:
    """A provider's answer in one shape: stop is "ok", "refusal" or "max_tokens"."""
    text: str
    stop: str
    usage: dict | object | None
    request_id: str | None = None
    turn: object | None = field(default=None, repr=False)     # Gemini: the model's Content, kept for the retry


def response_text(resp) -> str:
    return next((b.text for b in resp.content if getattr(b, "type", None) == "text"), "")


def _short(e: ValidationError) -> str:
    return "; ".join(f"{'.'.join(str(x) for x in err['loc'])}: {err['msg']}" for err in e.errors()[:6])


def validate(schema: type[BaseModel], text: str) -> BaseModel:
    return schema.model_validate_json(text)


# ---------------------------------------------------------------------------
# Gemini request and reply
# ---------------------------------------------------------------------------
GEMINI_THINKING = {"low": "LOW", "medium": "MEDIUM", "high": "HIGH"}
# Gemini counts thinking tokens against max_output_tokens; leave room for them on top
# of the answer's own limit so a reply is not cut off by the model's reasoning
THINKING_ALLOWANCE = {"low": 2048, "medium": 8192, "high": 16384}
# finish reasons that mean the model (or Google's filters) declined to answer
GEMINI_REFUSALS = {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "LANGUAGE", "IMAGE_SAFETY",
                   "IMAGE_PROHIBITED_CONTENT", "MODEL_ARMOR"}


def gemini_system(blocks: list[dict]) -> str:
    return "\n\n".join(b["text"] for b in blocks if b.get("type") == "text" and b.get("text"))


def gemini_parts(content) -> list:
    """Claude-style content (a string, or text/document/image blocks with base64 data)
    as Gemini parts; files become inline_data with their MIME type."""
    import base64

    from google.genai import types

    if isinstance(content, str):
        return [types.Part(text=content)]
    parts = []
    for b in content:
        kind = b.get("type")
        if kind == "text":
            parts.append(types.Part(text=b["text"]))
        elif kind in ("document", "image") and b.get("source", {}).get("type") == "base64":
            src = b["source"]
            parts.append(types.Part.from_bytes(data=base64.b64decode(src["data"]), mime_type=src["media_type"]))
    return parts


def gemini_contents(turns: list[dict]) -> list:
    from google.genai import types

    out = []
    for t in turns:
        if t.get("turn") is not None:
            out.append(t["turn"])                  # the model's own reply, thought signatures intact
        else:
            out.append(types.Content(role="model" if t["role"] == "assistant" else "user", parts=gemini_parts(t["content"])))
    return out


def gemini_config(req: Request):
    from google.genai import types

    return types.GenerateContentConfig(
        system_instruction=gemini_system(req.system) or None,
        response_mime_type="application/json",
        response_json_schema=api_schema(req.schema),
        max_output_tokens=req.max_tokens + THINKING_ALLOWANCE.get(req.effort, 8192),
        thinking_config=types.ThinkingConfig(thinking_level=GEMINI_THINKING.get(req.effort, "MEDIUM")),
        http_options=None if req.timeout is None else types.HttpOptions(
            timeout=int(time_for_call(req.timeout, req.deadline) * 1000), retry_options=types.HttpRetryOptions(attempts=1)),
    )


def _name(v) -> str:
    return (getattr(v, "name", None) or str(v or "")).split(".")[-1].upper()


def gemini_usage(meta) -> dict:
    """Gemini usage_metadata in ai_usage terms. prompt_token_count includes the cached
    tokens; output includes thinking tokens (billed at the output price)."""
    def g(name):
        return int(getattr(meta, name, 0) or 0) if meta is not None else 0

    cached = g("cached_content_token_count")
    return {"input_tokens": max(g("prompt_token_count") - cached, 0) + g("tool_use_prompt_token_count"),
            "output_tokens": g("candidates_token_count") + g("thoughts_token_count"),
            "cache_read_input_tokens": cached, "cache_creation_input_tokens": 0}


def gemini_reply(resp) -> Reply:
    usage = gemini_usage(getattr(resp, "usage_metadata", None))
    rid = getattr(resp, "response_id", None)
    feedback = getattr(resp, "prompt_feedback", None)
    if feedback is not None and getattr(feedback, "block_reason", None) and _name(feedback.block_reason) not in (
            "", "NONE", "BLOCKED_REASON_UNSPECIFIED"):
        return Reply("", "refusal", usage, rid)
    cands = getattr(resp, "candidates", None) or []
    if not cands:
        return Reply("", "refusal", usage, rid)
    cand = cands[0]
    reason = _name(getattr(cand, "finish_reason", None))
    content = getattr(cand, "content", None)
    text = "".join(p.text for p in (getattr(content, "parts", None) or []) if getattr(p, "text", None)
                   and not getattr(p, "thought", False))
    stop = "refusal" if reason in GEMINI_REFUSALS else "max_tokens" if reason == "MAX_TOKENS" else "ok"
    return Reply(text, stop, usage, rid, content)


def gemini_error(e) -> str:
    """Google's own explanation (status and message; it never contains the key), e.g.
    "403 PERMISSION_DENIED: The Gemini API free tier is not available for this project ..."."""
    msg = (getattr(e, "message", None) or str(e)).strip()
    head = " ".join(str(x) for x in (getattr(e, "code", None), getattr(e, "status", None)) if x)
    return f"{head}: {msg}" if head else msg


def _gemini_call(conn, cl, req: Request, model: str, turns: list[dict], **who) -> Reply:
    from google.genai import errors

    try:
        resp = cl.models.generate_content(model=model, contents=gemini_contents(turns), config=gemini_config(req))
    except errors.APIError as e:
        msg = gemini_error(e)
        if getattr(e, "code", None) in (401, 403) or "API key" in msg or "API_KEY" in msg:
            raise NotConfigured(f"Gemini refused the request: {msg}") from e
        log_usage(conn, task=req.task, model=model, outcome="error", **who)
        log.warning("%s on %s failed: %s", req.task, model, msg)
        raise (Busy if is_busy(e) else AIError)(f"the {req.task} call failed: {msg}") from e
    except TRANSPORT_ERRORS as e:
        log_usage(conn, task=req.task, model=model, outcome="error", **who)
        raise Busy(f"the {req.task} call failed: {type(e).__name__}") from e
    return gemini_reply(resp)


def _anthropic_call(conn, cl, req: Request, model: str, turns: list[dict], **who) -> Reply:
    import anthropic

    try:
        resp = cl.messages.create(**req.params([{"role": t["role"], "content": t["content"]} for t in turns]))
    except anthropic.AuthenticationError as e:
        raise NotConfigured("Anthropic credentials were rejected") from e
    except anthropic.APIError as e:
        log_usage(conn, task=req.task, model=model, outcome="error", **who)
        raise AIError(f"the {req.task} call failed: {getattr(e, 'message', e)}") from e
    rid = getattr(resp, "_request_id", None) or getattr(resp, "id", None)
    stop = {"refusal": "refusal", "max_tokens": "max_tokens"}.get(resp.stop_reason, "ok")
    return Reply(response_text(resp), stop, resp.usage, rid)


def structured_call(conn, req: Request, *, factory_id: str | None, user_id: str | None = None, ref: str | None = None,
                    client=None) -> BaseModel:
    """Call the task's model with its JSON schema; validate with Pydantic and retry
    once with the validation errors. Every call is logged to ai_usage. A request with a
    timeout moves to the fallback model when the first one is busy or too slow."""
    prov = provider()
    model = first = model_for(req.task, prov)
    call = _gemini_call if prov == "gemini" else _anthropic_call
    who = {"factory_id": factory_id, "user_id": user_id, "ref": ref}
    turns: list[dict] = [{"role": "user", "content": req.content}]
    for attempt in (1, 2):
        check_budget(conn, factory_id, task=req.task, model=model, user_id=user_id, ref=ref)
        try:
            reply = call(conn, client or get_client(prov), req, model, turns, **who)
        except Busy as e:
            other = fallback_for(model) if req.timeout is not None and model == first else None
            if other is None:
                raise
            log.warning("%s: %s is busy (%s); trying %s", req.task, model, e, other)
            model = other
            turns = [{**t, "turn": None} for t in turns]      # thought signatures belong to the first model
            reply = call(conn, client or get_client(prov), req, model, turns, **who)
        if reply.stop == "refusal":
            log_usage(conn, task=req.task, model=model, outcome="refused", usage=reply.usage, request_id=reply.request_id,
                      **who)
            raise Refused(f"the model declined the {req.task} request")
        try:
            if reply.stop == "max_tokens":
                raise ValueError("the reply was cut off at max_tokens")
            out = validate(req.schema, reply.text)
        except (ValidationError, ValueError) as e:
            log_usage(conn, task=req.task, model=model, outcome="invalid_output", usage=reply.usage,
                      request_id=reply.request_id, **who)
            if attempt == 2:
                raise InvalidOutput(f"the {req.task} reply failed validation twice") from e
            why = _short(e) if isinstance(e, ValidationError) else str(e)
            log.info("%s reply failed validation (%s); retrying once", req.task, why)
            turns = turns + [{"role": "assistant", "content": reply.text or "{}", "turn": reply.turn},
                             {"role": "user", "content": f"That JSON failed validation: {why}. "
                                                         "Return the corrected JSON object only."}]
            continue
        log_usage(conn, task=req.task, model=model, outcome="ok", usage=reply.usage, request_id=reply.request_id, **who)
        req.used_model = model
        return out
    raise InvalidOutput("unreachable")  # pragma: no cover


def dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, default=str, separators=(",", ":"))
