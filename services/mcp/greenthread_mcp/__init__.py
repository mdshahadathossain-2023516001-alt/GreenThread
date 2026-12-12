"""GreenThread MCP server (plan 3, phase J).

The server is a thin layer over the core service (services/core): every tool
calls code from plans 1 and 2 and adds no new calculation. It imports the core
package `app`, so services/core must be importable; in the repository layout it
is found automatically.
"""
from __future__ import annotations

import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
_CORE = REPO / "services" / "core"
if _CORE.is_dir() and str(_CORE) not in sys.path:
    sys.path.insert(0, str(_CORE))
