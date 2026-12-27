import json
import struct
from pathlib import Path

from app.messaging.kafka import _safe_json_deserialize
from app.schemas.events import (
    KafkaEnvelope,
    OrderCreatedEventPayload,
    PaymentSuccessfulEventPayload,
    ProductCreatedEventPayload,
)

FIXTURES_PATH = (
    Path(__file__).resolve().parents[4]
    / "packages"
    / "kafka"
    / "schemas"
    / "fixtures"
    / "cross-language-events.json"
)


def _encode_confluent_wire(schema_id: int, payload: dict) -> bytes:
    body = json.dumps(payload).encode("utf-8")
    return b"\x00" + struct.pack(">I", schema_id) + body


def test_recommendation_service_cross_language_contracts_and_wire_format():
    events = json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))["events"]

    for topic, model_cls in (
        ("order.created", OrderCreatedEventPayload),
        ("payment.successful", PaymentSuccessfulEventPayload),
        ("product.created", ProductCreatedEventPayload),
    ):
        entry = events[topic]
        envelope_dict = {"value": entry["payload"]}
        wire_bytes = _encode_confluent_wire(entry["schemaId"], envelope_dict)

        decoded = _safe_json_deserialize(wire_bytes)
        assert not decoded.get("_poison_pill"), f"{topic} treated as poison pill"

        env = KafkaEnvelope.model_validate(decoded)
        parsed = model_cls.model_validate(env.value)
        assert parsed is not None

    # Verify concrete field parity on canonical fixtures
    order_model = OrderCreatedEventPayload.model_validate(events["order.created"]["payload"])
    assert order_model.email == "buyer@larekmart.test"
    assert order_model.amount == 25000

    payment_model = PaymentSuccessfulEventPayload.model_validate(
        events["payment.successful"]["payload"]
    )
    assert payment_model.user_id == "user_contract_001"
    assert payment_model.session_id == "cs_contract_001"
    assert payment_model.amount == 25000

    product_model = ProductCreatedEventPayload.model_validate(
        events["product.created"]["payload"]
    )
    assert product_model.id == 42
    assert product_model.name == "Wireless Headphones"
    assert product_model.category_slug == "audio"
