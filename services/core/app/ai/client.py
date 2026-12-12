"""One way to call Claude for a task, with the plan-3 cost controls:

* model routing        models.model_for(task)
* structured outputs   output_config.format = the task's JSON schema; the reply is
                       validated with Pydantic and retried once on failure
* prompt caching       the static system blocks (prompt, few-shot examples,
                       emission-factor table) end with a cache_control marker
* budget guard         a factory past its monthly limit gets BudgetExceeded and
                       no call is made
* usage log            every call (and every blocked or cached one) is written to
                       ai_usage with its tokens and cost

Credentials come from ANTHROPIC_API_KEY (or `ant auth login` in development).
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from decimal import Decimal

from pydantic import BaseModel, ValidationError

from ..config import get_settings
from .models import cost_usd, model_for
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


_client = None


def get_client():
    """The Anthropic client, created once. Raises NotConfigured without credentials."""
    global _client
    if _client is None:
        try:
            import anthropic

            _client = anthropic.Anthropic(max_retries=2, timeout=120)
        except Exception as e:  # noqa: BLE001 - missing package or credentials
            raise NotConfigured(f"the Anthropic client could not be created: {e}") from e
    return _client


def set_client(client) -> None:
    """Swap the client (tests use an offline fake)."""
    global _client
    _client = client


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
    cost = 0.0 if cached_result else cost_usd(model, tin, tout, tread, twrite, batch)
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
    """Static system text as blocks; the last one carries the cache marker, so the
    whole static prefix is cached (5-minute TTL) and later calls read it at ~0.1x."""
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

    def params(self, messages: list[dict] | None = None) -> dict:
        """Messages API parameters (also used as a Message Batches request)."""
        return {"model": model_for(self.task), "max_tokens": self.max_tokens, "system": self.system,
                "messages": messages or [{"role": "user", "content": self.content}],
                "output_config": {"effort": self.effort,
                                  "format": {"type": "json_schema", "schema": api_schema(self.schema)}}}


def response_text(resp) -> str:
    return next((b.text for b in resp.content if getattr(b, "type", None) == "text"), "")


def _short(e: ValidationError) -> str:
    return "; ".join(f"{'.'.join(str(x) for x in err['loc'])}: {err['msg']}" for err in e.errors()[:6])


def validate(schema: type[BaseModel], text: str) -> BaseModel:
    return schema.model_validate_json(text)


def structured_call(conn, req: Request, *, factory_id: str | None, user_id: str | None = None, ref: str | None = None,
                    client=None) -> BaseModel:
    """Call the task's model with its JSON schema; validate with Pydantic and retry
    once with the validation errors. Every call is logged to ai_usage."""
    import anthropic

    model = model_for(req.task)
    messages = [{"role": "user", "content": req.content}]
    for attempt in (1, 2):
        check_budget(conn, factory_id, task=req.task, model=model, user_id=user_id, ref=ref)
        cl = client or get_client()
        try:
            resp = cl.messages.create(**req.params(messages))
        except anthropic.AuthenticationError as e:
            raise NotConfigured("Anthropic credentials were rejected") from e
        except anthropic.APIError as e:
            log_usage(conn, task=req.task, model=model, outcome="error", factory_id=factory_id, user_id=user_id, ref=ref)
            raise AIError(f"the {req.task} call failed: {getattr(e, 'message', e)}") from e
        rid = getattr(resp, "_request_id", None) or getattr(resp, "id", None)
        if resp.stop_reason == "refusal":
            log_usage(conn, task=req.task, model=model, outcome="refused", factory_id=factory_id, user_id=user_id,
                      usage=resp.usage, ref=ref, request_id=rid)
            raise Refused(f"the model declined the {req.task} request")
        text = response_text(resp)
        try:
            if resp.stop_reason == "max_tokens":
                raise ValueError("the reply was cut off at max_tokens")
            out = validate(req.schema, text)
        except (ValidationError, ValueError) as e:
            log_usage(conn, task=req.task, model=model, outcome="invalid_output", factory_id=factory_id, user_id=user_id,
                      usage=resp.usage, ref=ref, request_id=rid)
            if attempt == 2:
                raise InvalidOutput(f"the {req.task} reply failed validation twice") from e
            why = _short(e) if isinstance(e, ValidationError) else str(e)
            log.info("%s reply failed validation (%s); retrying once", req.task, why)
            messages = messages + [{"role": "assistant", "content": text or "{}"},
                                   {"role": "user", "content": f"That JSON failed validation: {why}. "
                                                               "Return the corrected JSON object only."}]
            continue
        log_usage(conn, task=req.task, model=model, outcome="ok", factory_id=factory_id, user_id=user_id, usage=resp.usage,
                  ref=ref, request_id=rid)
        return out
    raise InvalidOutput("unreachable")  # pragma: no cover


def dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, default=str, separators=(",", ":"))
