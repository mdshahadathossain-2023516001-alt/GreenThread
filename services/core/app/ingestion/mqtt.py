"""Live meter messages.

Gateways publish JSON to topic gt/{factory_id}/{meter_id} every 60 s:
  {"meter_id": "uuid", "ts": "2026-12-05T08:15:00Z", "value": 12.48, "unit": "kWh", "seq": 10452, "token": "gt_..."}
The same body can be POSTed to /ingest/readings with the token as a Bearer header.
"""
from __future__ import annotations

import json
import logging
import threading
from datetime import datetime

from pydantic import BaseModel, Field, ValidationError

from ..config import get_settings
from ..security import gateway_meter
from .readings import IngestResult, Reading, check_reading, rollup_touched, store_readings

log = logging.getLogger("greenthread.mqtt")


class MeterMessage(BaseModel):
    meter_id: str
    ts: datetime
    value: float
    unit: str | None = None
    seq: int | None = Field(default=None, ge=0)
    token: str | None = None


def handle_messages(conn, token: str, messages: list[dict], topic: str | None = None) -> IngestResult:
    result = IngestResult()
    gw = gateway_meter(conn, token)
    if not gw:
        result.reject("invalid_or_revoked_token")
        return result
    meter_id, factory_id = str(gw["meter_id"]), str(gw["factory_id"])
    if topic is not None and topic != f"gt/{factory_id}/{meter_id}":
        result.reject("topic_does_not_match_token", topic=topic)
        return result
    readings = []
    s = get_settings()
    for i, raw in enumerate(messages):
        try:
            msg = MeterMessage.model_validate(raw)
        except ValidationError as e:
            result.reject("invalid_message", index=i, detail=e.errors()[0]["msg"])
            continue
        if msg.meter_id != meter_id:
            result.reject("meter_does_not_match_token", index=i)
            continue
        ts = msg.ts.replace(second=0, microsecond=0)
        reason = check_reading(msg.value, ts, gw["max_per_minute"], late_days=s.late_data_days)
        if reason:
            result.reject(reason, index=i, value=msg.value)
            continue
        readings.append(Reading(meter_id, ts, msg.value, "raw"))
    store_readings(conn, readings, result)
    # late data (and the current hour) is rolled up straight away
    rollup_touched(conn, factory_id, result.hours_touched)
    return result


class MqttSubscriber:
    """Background subscriber, started when MQTT_URL is set (mqtt://user:pass@host:1883)."""

    def __init__(self, url: str, connection_factory):
        self.url = url
        self.connection_factory = connection_factory
        self._thread: threading.Thread | None = None
        self._client = None

    def start(self) -> None:
        import paho.mqtt.client as mqtt
        from urllib.parse import urlparse

        u = urlparse(self.url)
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="greenthread-core")
        if u.username:
            client.username_pw_set(u.username, u.password)
        if u.scheme == "mqtts":
            client.tls_set()
        client.on_connect = lambda c, *_: c.subscribe("gt/+/+", qos=1)
        client.on_message = self._on_message
        client.connect(u.hostname, u.port or (8883 if u.scheme == "mqtts" else 1883))
        self._client = client
        self._thread = threading.Thread(target=client.loop_forever, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        if self._client:
            self._client.disconnect()

    def _on_message(self, client, userdata, msg) -> None:
        try:
            body = json.loads(msg.payload)
            token = body.pop("token", None) if isinstance(body, dict) else None
            if not token:
                log.warning("message without token on %s", msg.topic)
                return
            with self.connection_factory() as conn:
                r = handle_messages(conn, token, [body], topic=msg.topic)
                conn.commit()
            if r.rejected:
                log.warning("rejected reading on %s: %s", msg.topic, r.errors)
        except Exception:  # noqa: BLE001
            log.exception("failed to handle message on %s", msg.topic)
