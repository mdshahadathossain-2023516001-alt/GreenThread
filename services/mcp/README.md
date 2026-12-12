# GreenThread MCP server (plan 3, phase J)

The MCP server lets AI assistants (Claude and others) use GreenThread through six
tools, with the same permissions as the person signed in. It is a thin layer:
every tool calls the existing services from plans 1 and 2 and adds no new
calculation.

It is built with the official Python MCP SDK. Version 2 of the SDK renamed
`FastMCP` to `MCPServer`; this is the same high-level server. It is served over
streamable HTTP at `/mcp`, in the same process as the core FastAPI service
(`greenthread_mcp/asgi.py`). The server is stateless and answers with JSON, so
any instance can take any request.

| Tool | Input | Output | Who | Writes |
|---|---|---|---|---|
| `extract_bill` | factory_id, file (base64 PDF or image, Bangla or English), content_type | utility, period, units, cost, confidence | factory admin, energy manager | a bill **draft for review** (never auto-approved) |
| `calculate_emissions` | factory_id, month (YYYY-MM) | t CO2e by source, with factor IDs and source links | any factory member | no |
| `detect_anomalies` | line_id, optional start and end | alerts with type, evidence, score and confidence | any factory member | no |
| `suggest_schedule` | factory_id, date | load moves that keep deadlines; peak and cost before and after | factory admin, energy manager | a **draft** schedule |
| `generate_passport` | order_id | draft passport ID and summary | factory admin, merchandiser | a **draft** passport; needs compliance-officer approval |
| `verify_passport` | passport_id or public_slug | valid, hash, signer, published_at | anyone, no sign-in | no |

No tool deletes or publishes anything.

## Auth

Each request carries the user's Supabase access token:

```
Authorization: Bearer <access token>
```

The server checks the token's signature and expiry (the same check as the
assistant endpoints). Every query then runs as that user, so row-level security
applies. A call for a factory the user does not belong to returns
`not permitted`. Unknown factories get the same answer, so the reply never shows
whether a factory exists. `verify_passport` also works without a token.

## Logging

Every call is written to `mcp_tool_calls`: user, factory, tool, the SHA-256 of the
input, status (`ok`, `not_permitted`, `unauthenticated`, `invalid`, `not_found`,
`error`) and duration. Inputs are stored only as a hash, so bill files and factory
data are never copied into the log. The table is append-only. In the web app,
**Audit** lists these calls next to `audit_log`.

## Running

```bash
PYTHONPATH=services/mcp services/core/.venv/bin/uvicorn greenthread_mcp.asgi:app --port 8000
```

In production, build `services/mcp/Dockerfile` from the repository root. It runs
the core API and `/mcp` together. Set `MCP_ALLOWED_HOSTS` to the public host
name, which turns on the SDK's DNS-rebinding protection for it.

To connect Claude, add a custom connector with the URL `https://<core host>/mcp`.
The client must send the user's GreenThread access token as a bearer token.

## Tests

`services/core/tests/test_mcp.py` calls `/mcp` over HTTP with JSON-RPC. It checks
that:
- each tool returns the same numbers as the matching `/api/v1` route;
- a buyer token is refused by `calculate_emissions`;
- `verify_passport` works without a token and catches a tampered passport;
- `generate_passport` never publishes;
- refused calls are logged.

`supabase/tests/database/15_mcp.sql` covers the log's row-level security.
