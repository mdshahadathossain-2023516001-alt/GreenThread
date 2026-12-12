"""The core FastAPI service with the MCP server at /mcp, in one process.

    uvicorn greenthread_mcp.asgi:app        (PYTHONPATH=services/mcp; services/core is found from it)

The MCP endpoint speaks streamable HTTP, statelessly and with JSON responses, so
any instance can answer any request. MCP_ALLOWED_HOSTS (comma-separated, e.g.
"core.example.com") turns on the SDK's DNS-rebinding protection for those hosts;
without it only localhost and the test client's host are accepted.
"""
from __future__ import annotations

import os
from contextlib import asynccontextmanager

from mcp.server.transport_security import TransportSecuritySettings
from starlette.applications import Starlette
from starlette.routing import Mount

from . import server  # noqa: F401 - also puts services/core on the path
from app.main import app as core_app  # noqa: E402


def _security() -> TransportSecuritySettings:
    hosts = [h.strip() for h in os.environ.get("MCP_ALLOWED_HOSTS", "").split(",") if h.strip()]
    local = ["localhost", "localhost:*", "127.0.0.1", "127.0.0.1:*", "testserver"]
    origins = [f"https://{h}" for h in hosts]
    return TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=hosts + local,
                                     allowed_origins=origins + ["http://localhost:*", "http://127.0.0.1:*"])


mcp_http = server.mcp.streamable_http_app(streamable_http_path="/mcp", stateless_http=True, json_response=True,
                                          transport_security=_security())


@asynccontextmanager
async def lifespan(_app):
    async with core_app.router.lifespan_context(core_app):
        async with server.mcp.session_manager.run():
            yield


app = Starlette(routes=[*mcp_http.routes, Mount("/", app=core_app)], lifespan=lifespan)
