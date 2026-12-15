import json
import struct
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.kafka.consumer import _process_single_message, _safe_json_deserialize

FIXTURES_PATH = (
    Path(__file__).resolve().parents[3]
    / "packages"
    / "kafka"
    / "schemas"
    / "fixtures"
    / "cross-language-events.json"
)


def _encode_confluent_wire(schema_id: int, payload: dict) -> bytes:
    body = json.dumps(payload).encode("utf-8")
    return b"\x00" + struct.pack(">I", schema_id) + body


def _load_fixtures() -> dict:
    return json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))["events"]


def test_confluent_wire_format_deserialization_across_all_canonical_events():
    events = _load_fixtures()
    for topic in ("order.created", "payment.successful", "payment.failed", "payout.scheduled"):
        entry = events[topic]
        envelope = {"value": entry["payload"]}

        # Plain JSON
        decoded_plain = _safe_json_deserialize(json.dumps(envelope).encode("utf-8"))
        assert decoded_plain == envelope

        # 5-byte Confluent/Karapace wire format
        wire_bytes = _encode_confluent_wire(entry["schemaId"], envelope)
        decoded_wire = _safe_json_deserialize(wire_bytes)
        assert decoded_wire == envelope
        assert not decoded_wire.get("_poison_pill")


@pytest.mark.asyncio
async def test_fraud_consumer_accepts_canonical_order_and_payout_fixtures():
    import asyncio

    events = _load_fixtures()
    sem = asyncio.Semaphore(2)

    with (
        patch("app.kafka.consumer.velocity_tracker.record_event", new_callable=AsyncMock, return_value=1),
        patch("app.kafka.consumer.fraud_service.assess_risk", new_callable=AsyncMock) as mock_assess,
    ):
        for topic in ("order.created", "payout.scheduled"):
            entry = events[topic]
            wire_bytes = _encode_confluent_wire(entry["schemaId"], {"value": entry["payload"]})
            msg = SimpleNamespace(
                topic=topic,
                value=_safe_json_deserialize(wire_bytes),
                headers=[],
            )
            ok = await _process_single_message(msg, sem)
            assert ok is True

        assert mock_assess.await_count == 2
        order_req = mock_assess.await_args_list[0].args[0]
        assert order_req.workflow == "ORDER"
        assert order_req.entityId == "ord_contract_001"
        assert order_req.userId == "user_contract_001"
        assert order_req.amount == 250.0  # 25000 paisa normalized to 250.00

        payout_req = mock_assess.await_args_list[1].args[0]
        assert payout_req.workflow == "PAYOUT"
        assert payout_req.entityId == "po_contract_001"
        assert payout_req.sellerId == "seller_contract_001"
