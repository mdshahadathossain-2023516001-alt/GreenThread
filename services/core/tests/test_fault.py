"""AI4I fault classifier and its use as anomaly evidence."""
from datetime import datetime, timezone

from app.ml import fault

from .conftest import FACTORY

COMPRESSOR = "20000000-0000-4000-8000-000000000006"   # Utilities line
SEWING_1 = "20000000-0000-4000-8000-000000000002"


def test_classifier_learns_failure_rules():
    model, metrics = fault.train(fault.synthetic(6000))
    assert metrics["roc_auc"] > 0.95 and metrics["recall_at_0_5"] > 0.7, metrics
    healthy = {"type": "M", "air_temp_k": 300, "process_temp_k": 310, "rpm": 1500, "torque_nm": 40, "tool_wear_min": 20}
    overstrain = {**healthy, "torque_nm": 65, "tool_wear_min": 220}
    p = model.predict_proba(fault.with_derived(__import__("pandas").DataFrame([healthy, overstrain]))[fault.FEATURES])[:, 1]
    assert p[0] < 0.2 and p[1] > 0.8


def test_anomalies_use_fault_probability(client, headers, conn):
    ts = datetime(2026, 11, 20, 6, tzinfo=timezone.utc).isoformat()
    body = {"factory_id": FACTORY, "machine_readings": [
        {"meter_id": COMPRESSOR, "ts": ts, "type": "L", "air_temp_k": 300, "process_temp_k": 310, "rpm": 1300,
         "torque_nm": 70, "tool_wear_min": 210},
        {"meter_id": SEWING_1, "ts": ts, "type": "M", "air_temp_k": 300, "process_temp_k": 310, "rpm": 1500,
         "torque_nm": 40, "tool_wear_min": 10}]}
    conn.execute("delete from public.ml_models where kind = 'fault'")     # other tests may have trained one
    conn.commit()
    r = client.post("/anomalies", json=body, headers=headers)
    assert r.status_code == 200 and r.json()["fault_model"]["status"] == "not_trained"

    model, metrics = fault.train(fault.synthetic(6000))
    fault.save(conn, model, metrics, source="synthetic test data")
    conn.commit()
    r = client.post("/anomalies", json=body, headers=headers)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["fault_model"]["scored"] == 2
    risky = [e for e in out["events"] if e["kind"] == "machine_fault_risk"]
    assert len(risky) == 1 and risky[0]["evidence"]["meter_id"] == COMPRESSOR
    # energy anomalies on the compressor's line now carry the failure probability
    utility = [e for e in out["events"] if e["kind"] == "idle_compressor"]
    assert utility and all("fault_probability" in e["evidence"] for e in utility)


def test_machine_readings_are_validated(client, headers):
    bad = {"factory_id": FACTORY, "machine_readings": [{"meter_id": COMPRESSOR, "ts": "2026-11-20T06:00:00Z",
                                                        "air_temp_k": 5, "process_temp_k": 310, "rpm": 1, "torque_nm": 1,
                                                        "tool_wear_min": 1}]}
    assert client.post("/anomalies", json=bad, headers=headers).status_code == 422
