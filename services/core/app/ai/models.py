"""Provider, model routing and prices (plan 3: the cheapest model that does each task well).

LLM_PROVIDER picks the API for every model call: "gemini" (the default) or
"anthropic". Each provider routes a fast, cheap model to bill extraction and topic
classification and a stronger one to passport text, standards answers and the data
assistant. Each task's model can be overridden by environment variable.

Gemini (models checked against https://ai.google.dev/gemini-api/docs/models on
2026-12-16): gemini-3.5-flash-lite, Google's model for structured JSON extraction
at scale, and gemini-4-hydrogen. Both are on the free and paid tiers;
gemini-4-neon and gemini-4-carbon need the paid tier.

Prices are USD per million tokens. Gemini prices come from the ai_model_prices
table (migration 20261216000001), not from this file; Claude prices are kept here
as before (Claude API reference, checked 2026-12-12). A model with no price is
counted at the highest known price.
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass

log = logging.getLogger("greenthread.ai")

PROVIDERS = ("gemini", "anthropic")

ROUTES = {
    "gemini": {
        "bill_extraction": ("BILL_MODEL", "gemini-3.5-flash-lite"),
        "topic": ("TOPIC_MODEL", "gemini-3.5-flash-lite"),
        "passport_writer": ("PASSPORT_MODEL", "gemini-4-hydrogen"),
        "standards_qa": ("STANDARDS_MODEL", "gemini-4-hydrogen"),
        "assistant": ("ASSISTANT_MODEL", "gemini-4-hydrogen"),
    },
    "anthropic": {
        "bill_extraction": ("BILL_MODEL", "claude-haiku-5-5"),
        "topic": ("TOPIC_MODEL", "claude-haiku-5-5"),
        "passport_writer": ("PASSPORT_MODEL", "claude-sonnet-5-5"),
        "standards_qa": ("STANDARDS_MODEL", "claude-sonnet-5-5"),
        "assistant": ("ASSISTANT_MODEL", "claude-sonnet-5-5"),
    },
}

# Claude: model: (input, output, cache read, 5-minute cache write) per MTok
PRICES = {
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
    "claude-sonnet-5-5": (2.00, 10.00, 0.10, 2.50),
    "claude-opus-5-5": (4.00, 20.00, 0.20, 5.00),
}
# Haiku 5.5 costs more when the prompt is over 100K tokens
LONG_PROMPT = {"claude-haiku-5-5": (100_000, (0.50, 2.50, 0.05, 0.625))}
BATCH_DISCOUNT = 0.5
_FALLBACK = max(PRICES.values())        # unknown model: count it at the highest known price


class UnknownProvider(ValueError):
    pass


def provider() -> str:
    """The LLM provider from LLM_PROVIDER (default gemini)."""
    p = (os.environ.get("LLM_PROVIDER") or "gemini").strip().lower()
    if p not in PROVIDERS:
        raise UnknownProvider(f"LLM_PROVIDER={p!r} is not supported; use gemini or anthropic")
    return p


def provider_of(model: str) -> str:
    return "anthropic" if model.startswith("claude") else "gemini" if model.startswith("gemini") else provider()


def model_for(task: str, prov: str | None = None) -> str:
    env, default = ROUTES[prov or provider()][task]
    return os.environ.get(env) or default


# A second model for answers a person is waiting for: used when the first is overloaded,
# rate-limited or too slow. Each model has its own capacity and quota at Google.
FALLBACKS = {"gemini-3.5-flash-lite": "gemini-4-hydrogen"}
DEFAULT_FALLBACK = {"gemini": "gemini-3.5-flash-lite"}


def fallback_for(model: str) -> str | None:
    """The model to try when this one does not answer in time (None: there is none)."""
    return FALLBACKS.get(model) or DEFAULT_FALLBACK.get(provider_of(model))


@dataclass(frozen=True)
class Price:
    """USD per million tokens."""
    input: float
    output: float
    cache_read: float = 0.0
    cache_write: float | None = None        # None: same as input
    batch_input: float | None = None        # None: half the standard price
    batch_output: float | None = None
    batch_cache_read: float | None = None

    @classmethod
    def from_tuple(cls, t: tuple) -> "Price":
        return cls(input=t[0], output=t[1], cache_read=t[2], cache_write=t[3])


def table_price(conn, model: str) -> Price | None:
    """The model's row in ai_model_prices, or None."""
    if conn is None:
        return None
    row = conn.execute(
        """select input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, batch_input_per_mtok,
                  batch_output_per_mtok, batch_cache_read_per_mtok from public.ai_model_prices where model = %s""",
        (model,)).fetchone()
    if row is None:
        return None
    v = list(row.values()) if isinstance(row, dict) else list(row)
    f = [None if x is None else float(x) for x in v]
    return Price(input=f[0], output=f[1], cache_read=f[2] or 0.0, cache_write=f[3], batch_input=f[4], batch_output=f[5],
                 batch_cache_read=f[6])


def _highest(conn) -> Price:
    best = Price.from_tuple(_FALLBACK)
    if conn is not None:
        row = conn.execute("""select max(input_per_mtok) as i, max(output_per_mtok) as o, max(cache_read_per_mtok) as r
                                from public.ai_model_prices where kind = 'generate'""").fetchone()
        v = list(row.values()) if isinstance(row, dict) else list(row)
        if v[0] is not None and float(v[0]) > best.input:
            best = Price(input=float(v[0]), output=float(v[1]), cache_read=float(v[2] or 0))
    return best


def cost_usd(model: str, input_tokens: int = 0, output_tokens: int = 0, cache_read: int = 0, cache_write: int = 0,
             batch: bool = False, conn=None) -> float:
    """Cost of one call. Gemini prices are read from ai_model_prices (needs conn);
    Claude prices from PRICES. input_tokens excludes cached tokens."""
    price = table_price(conn, model)
    if price is None and model in PRICES:
        t = PRICES[model]
        long = LONG_PROMPT.get(model)
        if long and input_tokens + cache_read + cache_write > long[0]:
            t = long[1]
        price = Price.from_tuple(t)
    if price is None:
        log.warning("no price for model %s; counting it at the highest known price", model)
        price = _highest(conn)
    write = price.cache_write if price.cache_write is not None else price.input
    if batch and price.batch_input is not None:
        p_in, p_read = price.batch_input, (price.batch_cache_read if price.batch_cache_read is not None else price.cache_read)
        p_out = price.batch_output if price.batch_output is not None else price.output * BATCH_DISCOUNT
        p_write = write * BATCH_DISCOUNT if price.cache_write is not None else p_in
        usd = (input_tokens * p_in + output_tokens * p_out + cache_read * p_read + cache_write * p_write) / 1_000_000
        return round(usd, 6)
    usd = (input_tokens * price.input + output_tokens * price.output + cache_read * price.cache_read
           + cache_write * write) / 1_000_000
    return round(usd * (BATCH_DISCOUNT if batch else 1.0), 6)
