"""Loads the task prompts and few-shot examples from services/core/prompts/."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

DIR = Path(__file__).resolve().parents[2] / "prompts"
BILL_EXAMPLES = ("desco", "titas", "reb")


@lru_cache
def text(name: str) -> str:
    return (DIR / f"{name}.md").read_text(encoding="utf-8").strip()


@lru_cache
def bill_examples() -> str:
    parts = []
    for i, name in enumerate(BILL_EXAMPLES, 1):
        bill = (DIR / "examples" / f"{name}.txt").read_text(encoding="utf-8").strip()
        out = json.loads((DIR / "examples" / f"{name}.json").read_text(encoding="utf-8"))
        parts.append(f"<example {i}: {name}>\nBill text:\n{bill}\n\nOutput:\n{json.dumps(out, ensure_ascii=False)}\n</example {i}>")
    return "Examples (account numbers masked):\n\n" + "\n\n".join(parts)


def schema_file(name: str) -> dict:
    return json.loads((DIR / f"{name}.schema.json").read_text(encoding="utf-8"))
