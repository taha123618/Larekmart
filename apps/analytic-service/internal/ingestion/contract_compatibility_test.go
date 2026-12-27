package ingestion

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/segmentio/kafka-go"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/metrics"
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

func TestCrossLanguageContractCompatibility_AnalyticService(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "..", "..", "packages", "kafka", "schemas", "fixtures", "cross-language-events.json")
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("failed to load canonical cross-language fixtures at %s: %v", fixturePath, err)
	}

	var fixtures crossLanguageFixtureFile
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatalf("failed to parse canonical fixtures JSON: %v", err)
	}

	store := metrics.NewStore()
	batcher := NewBatcher(nil, nil, 100, 50*time.Millisecond, 500)
	consumer := &KafkaConsumer{
		store:   store,
		batcher: batcher,
	}

	topicsToVerify := []string{
		"order.created",
		"payment.successful",
		"payment.failed",
		"inventory.stock.sold",
		"payout.scheduled",
		"payout.completed",
		"commission.calculated",
		"product.created",
		"product.viewed",
		"user.registered",
	}

	for _, topic := range topicsToVerify {
		entry, ok := fixtures.Events[topic]
		if !ok {
			t.Fatalf("canonical fixture missing topic %q consumed by analytic-service", topic)
		}

		envelopeBytes, err := json.Marshal(map[string]interface{}{"value": entry.Payload})
		if err != nil {
			t.Fatalf("failed to marshal envelope for %s: %v", topic, err)
		}
		wireBytes := encodeConfluentWire(entry.SchemaID, envelopeBytes)

		// Verify wire-format header stripping produces valid decodable payload
		stripped := stripConfluentWireHeader(wireBytes)
		var env struct {
			Value map[string]interface{} `json:"value"`
		}
		if err := json.Unmarshal(stripped, &env); err != nil {
			t.Fatalf("[%s] wire-format payload failed JSON decode: %v", topic, err)
		}

		// Verify processMessage ingests both plain JSON and Confluent wire-format messages
		before := batcher.QueueLength()
		consumer.processMessage(kafka.Message{
			Topic: topic,
			Value: wireBytes,
			Time:  time.Now().UTC(),
		})
		if batcher.QueueLength() != before+1 {
			t.Fatalf("[%s] expected batcher queue to increment for wire-format message", topic)
		}
	}

	// Verify monetary extraction matches canonical numeric `amount`
	orderAmount := extractAmount(fixtures.Events["order.created"].Payload)
	if orderAmount != 25000 {
		t.Errorf("expected extractAmount(order.created) = 25000, got %v", orderAmount)
	}
	paymentAmount := extractAmount(fixtures.Events["payment.successful"].Payload)
	if paymentAmount != 25000 {
		t.Errorf("expected extractAmount(payment.successful) = 25000, got %v", paymentAmount)
	}
}
