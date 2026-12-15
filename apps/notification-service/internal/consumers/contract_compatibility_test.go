package consumers

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/taha123618/Larekmart/apps/notification-service/internal/models"
)

type crossLanguageFixtureFile struct {
	SchemaVersion string `json:"schemaVersion"`
	Events        map[string]struct {
		SchemaID uint32                 `json:"schemaId"`
		Payload  map[string]interface{} `json:"payload"`
	} `json:"events"`
}

func encodeConfluentWire(schemaID uint32, body []byte) []byte {
	out := make([]byte, 5+len(body))
	out[0] = 0x00
	binary.BigEndian.PutUint32(out[1:5], schemaID)
	copy(out[5:], body)
	return out
}

func TestCrossLanguageContractCompatibility_NotificationService(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "..", "..", "packages", "kafka", "schemas", "fixtures", "cross-language-events.json")
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("failed to load canonical cross-language fixtures at %s: %v", fixturePath, err)
	}

	var fixtures crossLanguageFixtureFile
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatalf("failed to parse canonical fixtures JSON: %v", err)
	}

	requiredTopics := []string{
		"order.created",
		"order.confirmed",
		"payment.successful",
		"payout.scheduled",
		"payout.completed",
		"notification.dispatch",
		"user.registered",
	}

	for _, topic := range requiredTopics {
		entry, ok := fixtures.Events[topic]
		if !ok {
			t.Fatalf("canonical fixture missing topic %q consumed by notification-service", topic)
		}

		// Wrap in standard monorepo envelope { "value": payload } AND encode with 5-byte Confluent wire header
		envelopeBytes, err := json.Marshal(map[string]interface{}{"value": entry.Payload})
		if err != nil {
			t.Fatalf("failed to marshal envelope for %s: %v", topic, err)
		}
		wireBytes := encodeConfluentWire(entry.SchemaID, envelopeBytes)

		// Verify stripConfluentWireHeader cleanly decodes BOTH wire-format and plain JSON
		for _, tc := range []struct {
			name string
			data []byte
		}{
			{name: "plain_json", data: envelopeBytes},
			{name: "confluent_wire_format", data: wireBytes},
		} {
			stripped := stripConfluentWireHeader(tc.data)
			var env models.KafkaEnvelope
			if err := json.Unmarshal(stripped, &env); err != nil {
				t.Fatalf("[%s/%s] failed to unmarshal KafkaEnvelope: %v", topic, tc.name, err)
			}
			if len(env.Value) == 0 {
				t.Fatalf("[%s/%s] decoded empty payload", topic, tc.name)
			}
			eventID := extractOrComputeEventID(topic, nil, stripped, env.Value)
			if eventID == "" {
				t.Fatalf("[%s/%s] computed empty eventID", topic, tc.name)
			}
		}
	}

	// Verify specific required fields expected by Go notification handlers
	orderCreated := fixtures.Events["order.created"].Payload
	if _, ok := orderCreated["amount"].(float64); !ok {
		t.Errorf("order.created fixture must provide numeric `amount` for Go handler")
	}
	if _, ok := orderCreated["orderId"].(string); !ok {
		t.Errorf("order.created fixture must provide string `orderId` for Go handler")
	}
	if _, ok := orderCreated["email"].(string); !ok {
		t.Errorf("order.created fixture must provide string `email` for Go handler")
	}

	orderConfirmed := fixtures.Events["order.confirmed"].Payload
	if _, ok := orderConfirmed["orderId"].(string); !ok {
		t.Errorf("order.confirmed fixture must provide string `orderId`")
	}
	if _, ok := orderConfirmed["userId"].(string); !ok {
		t.Errorf("order.confirmed fixture must provide string `userId`")
	}
}
