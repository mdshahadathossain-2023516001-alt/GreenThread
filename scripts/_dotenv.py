"""Load services/core/.env into the environment for the scripts in scripts/.

Only settings that are not already set in the shell are taken from the file, so
a variable set on the command line still wins. Set GREENTHREAD_ENV_FILE to use
another file, or to "none" to skip it. Called only when a script is run, never
when a test imports one.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load() -> str | None:
    choice = os.environ.get("GREENTHREAD_ENV_FILE", "")
    if choice.lower() == "none":
        return None
    path = Path(choice) if choice else ROOT / "services/core/.env"
    if not path.exists():
        return None
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from check_env import parse

    for key, value in parse(path)[0].items():
        if value and key not in os.environ:
            os.environ[key] = value
    print(f"settings from {path}", file=sys.stderr)
    return str(path)
