"""Passport text (plan 3: passport_writer on the strong model: Gemini 4 Hydrogen or Claude Sonnet).

The model writes a plain English and Bangla summary of a passport payload, with
key points that each name the payload figure they state. Python then checks:
  * every number in the summaries and points appears in the payload (rounding
    allowed, and a share may be written as a percent; no other conversion);
  * every point's source_ref is a JSON path to a value in the payload.
A text that fails is rejected and regenerated, three attempts at most. Only a
verified text is stored for display, tied to the digest of the payload it
describes, so it disappears from the public page if the payload changes.
"""
from __future__ import annotations

import json
import logging

from ..assistant.agent import unverified_numbers
from ..assistant.reference import factors_markdown
from . import client as ai
from . import prompts
from .schemas import PassportText

log = logging.getLogger("greenthread.ai.passport")
MAX_ATTEMPTS = 3
SCALES = (1, 100)            # as printed, or a share as a percent


def resolve(payload, path: str):
    """Value at a dotted JSON path (list indexes as numbers); KeyError if absent."""
    node = payload
    for part in path.strip().removeprefix("$.").split("."):
        if isinstance(node, list):
            node = node[int(part)]
        elif isinstance(node, dict):
            node = node[part]
        else:
            raise KeyError(path)
    return node


def check(text: PassportText, payload: dict) -> list[str]:
    """Problems with a generated text; empty when it may be shown."""
    context = json.dumps(payload, ensure_ascii=False)
    problems = []
    for name, body in [("summary_en", text.summary_en), ("summary_bn", text.summary_bn),
                       *[(f"points.{i}", p.text) for i, p in enumerate(text.points)]]:
        bad = unverified_numbers(body, context, SCALES)
        if bad:
            problems.append(f"{name}: numbers not in the payload: {', '.join(bad)}")
    for i, p in enumerate(text.points):
        try:
            resolve(payload, p.source_ref)
        except (KeyError, IndexError, ValueError):
            problems.append(f"points.{i}: source_ref {p.source_ref!r} is not a path in the payload")
    return problems


def generate(conn, passport_id: str, user_id: str | None = None, client=None) -> dict:
    p = conn.execute("""select id::text as id, factory_id::text as factory_id, payload, public.payload_digest(payload) as digest
                          from public.passports where id = %s""", (passport_id,)).fetchone()
    if p is None:
        raise LookupError("passport not found")
    payload = p["payload"]
    system = ai.system_blocks(prompts.text("passport_writer"),
                              "Emission factors GreenThread uses (for context only; quote numbers from the payload):\n\n"
                              + factors_markdown(conn))
    content = "Passport payload:\n" + ai.dumps(payload)
    problems: list[str] = []
    out = None
    attempt = 0
    for attempt in range(1, MAX_ATTEMPTS + 1):
        msg = content if not problems else (content + "\n\nYour previous text was rejected: " + "; ".join(problems)
                                            + ". Write it again using only numbers and paths from the payload.")
        out = ai.structured_call(conn, ai.Request(task="passport_writer", system=system, content=msg, schema=PassportText,
                                                  max_tokens=4096), factory_id=p["factory_id"], user_id=user_id,
                                 ref=passport_id, client=client)
        problems = check(out, payload)
        if not problems:
            break
        log.info("passport text attempt %s rejected: %s", attempt, problems)
    status = "rejected" if problems else "verified"
    row = conn.execute(
        """insert into public.passport_texts (passport_id, factory_id, payload_digest, status, summary_en, summary_bn, points,
                                              attempts, unverified, model, created_by)
           values (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s::jsonb, %s, %s) returning id::text as id, created_at""",
        (passport_id, p["factory_id"], p["digest"], status, out.summary_en if not problems else None,
         out.summary_bn if not problems else None, json.dumps([x.model_dump() for x in out.points] if not problems else []),
         attempt, json.dumps(problems), ai.model_for("passport_writer"), user_id)).fetchone()
    result = {"id": row["id"], "status": status, "attempts": attempt, "problems": problems, "created_at": row["created_at"]}
    if not problems:
        result.update(out.model_dump())
    return result
