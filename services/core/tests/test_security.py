"""The service's own limits: body size, no public API pages, no CORS."""
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.main import app
from app.security import MaxBody

small = FastAPI()
small.add_middleware(MaxBody, limit=100)


@small.post("/")
async def size(request: Request):
    return len(await request.body())


def test_body_limit():
    with TestClient(small) as c:
        assert c.post("/", content=b"x" * 100).json() == 100
        assert c.post("/", content=b"x" * 101).status_code == 413
        # in pieces, without saying how long it is
        r = c.post("/", content=(b"x" * 60 for _ in range(2)))
        assert r.status_code == 413 and r.json()["error"]["code"] == "too_large"


def test_no_api_pages_and_no_cors(client):
    assert any(m.cls is MaxBody for m in app.user_middleware)
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404
    r = client.get("/health", headers={"origin": "https://evil.example"})
    assert r.status_code == 200 and "access-control-allow-origin" not in r.headers
