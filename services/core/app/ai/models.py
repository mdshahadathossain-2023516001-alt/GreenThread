"""Model routing and prices (plan 3: the cheapest model that does each task well).

Haiku for bill extraction and topic classification; Sonnet for passport text,
standards answers and the data assistant. Each task's model can be overridden by
environment variable. Prices are USD per million tokens, from the Claude API
reference checked on 2026-12-12; update them here when Anthropic changes them.
"""
from __future__ import annotations

import logging
import os

log = logging.getLogger("greenthread.ai")

ROUTES = {
    "bill_extraction": ("BILL_MODEL", "claude-haiku-5-5"),
    "topic": ("TOPIC_MODEL", "claude-haiku-5-5"),
    "passport_writer": ("PASSPORT_MODEL", "claude-sonnet-5-5"),
    "standards_qa": ("STANDARDS_MODEL", "claude-sonnet-5-5"),
    "assistant": ("ASSISTANT_MODEL", "claude-sonnet-5-5"),
}

# model: (input, output, cache read, 5-minute cache write) per MTok
PRICES = {
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
    "claude-sonnet-5-5": (2.00, 10.00, 0.10, 2.50),
    "claude-opus-5-5": (4.00, 20.00, 0.20, 5.00),
}
# Haiku 5.5 costs more when the prompt is over 100K tokens
LONG_PROMPT = {"claude-haiku-5-5": (100_000, (0.50, 2.50, 0.05, 0.625))}
BATCH_DISCOUNT = 0.5
_FALLBACK = max(PRICES.values())        # unknown model: count it at the highest known price


def model_for(task: str) -> str:
    env, default = ROUTES[task]
    return os.environ.get(env) or default


def cost_usd(model: str, input_tokens: int = 0, output_tokens: int = 0, cache_read: int = 0, cache_write: int = 0,
             batch: bool = False) -> float:
    prices = PRICES.get(model)
    if prices is None:
        log.warning("no price for model %s; counting it at the highest known price", model)
        prices = _FALLBACK
    long = LONG_PROMPT.get(model)
    if long and input_tokens + cache_read + cache_write > long[0]:
        prices = long[1]
    p_in, p_out, p_read, p_write = prices
    usd = (input_tokens * p_in + output_tokens * p_out + cache_read * p_read + cache_write * p_write) / 1_000_000
    return round(usd * (BATCH_DISCOUNT if batch else 1.0), 6)
