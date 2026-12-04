from .conftest import FACTORY


def test_auth_required(client):
    assert client.post("/forecast", json={"factory_id": FACTORY}).status_code == 401
    r = client.post("/forecast", json={"factory_id": FACTORY}, headers={"X-Core-Key": "wrong"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "unauthorized"


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_forecast_trains_factory_model_and_writes_rows(client, headers, conn):
    r = client.post("/forecast", json={"factory_id": FACTORY, "horizon": "day"}, headers=headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["model_scope"] == "factory"         # 45 days >= 30 days
    assert body["hours"] == 24 and body["rows_written"] == 24 * 7    # 6 lines + shared
    assert 0 < body["test_wape"] < 0.3
    n = conn.execute("select count(*) as n from public.forecasts where factory_id = %s", (FACTORY,)).fetchone()["n"]
    assert n >= 168
    h = client.get("/health").json()
    assert any(m["kind"] == "forecast" for m in h["models"])


def test_anomalies_find_injected_events(client, headers):
    r = client.post("/anomalies", json={"factory_id": FACTORY}, headers=headers)
    assert r.status_code == 200, r.text
    kinds = r.json()["by_kind"]
    assert kinds.get("idle_machines", 0) >= 3        # Sewing 2 on Fridays
    assert kinds.get("idle_compressor", 0) >= 1      # compressor leak week
    assert kinds.get("load_per_piece_spike", 0) >= 1 # washing spike


def test_five_ranked_recommendations_and_rejection_feedback(client, headers, conn):
    r = client.post("/recommendations", json={"factory_id": FACTORY}, headers=headers)
    assert r.status_code == 200, r.text
    recs = r.json()["recommendations"]
    assert len(recs) >= 5
    assert [x["rank"] for x in recs] == list(range(1, len(recs) + 1))
    assert all(x["saving_bdt"] > 0 and 0 < x["confidence"] <= 1 for x in recs)
    scores = [x["score"] for x in recs]
    assert scores == sorted(scores, reverse=True)

    top = recs[0]["type"]
    row = conn.execute("select id from public.recommendations where factory_id = %s and type = %s and status = 'open'",
                       (FACTORY, top)).fetchone()
    conn.execute("update public.recommendations set status = 'rejected', status_reason = 'not possible here' where id = %s", (row["id"],))
    conn.commit()
    again = client.post("/recommendations", json={"factory_id": FACTORY}, headers=headers).json()["recommendations"]
    new = next(x for x in again if x["type"] == top)
    assert abs(new["score"] - recs[0]["score"] / 2) < 1      # one rejection halves the rule's score
    rejected = conn.execute("select count(*) as n from public.recommendations where factory_id = %s and status = 'rejected'",
                            (FACTORY,)).fetchone()["n"]
    assert rejected == 1     # history kept


def test_nightly_job(client, headers):
    r = client.post("/jobs/nightly", headers=headers)
    assert r.status_code == 200, r.text
    s = r.json()["factories"][FACTORY]
    assert "error" not in s and s["forecast_rows"] == 168 * 7 and s["recommendations"] >= 5
    assert s["schedule"] in ("optimal", "feasible")       # tomorrow's peak-load plan


def test_export_passports(client, headers):
    r = client.post("/jobs/export-passports", headers=headers)
    assert r.status_code == 200 and r.json()["path"].startswith("passports/")
