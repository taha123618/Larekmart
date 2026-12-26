package ingestion

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/segmentio/kafka-go"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/metrics"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/privacy"
)

func TestProcessMessagePseudonymizesBeforeEnqueue(t *testing.T) {
	store := metrics.NewStore()
	batcher := NewBatcher(nil, nil, 10, time.Second, 10)
	pseudo := privacy.NewPseudonymizer("test-secret")
	consumer := &KafkaConsumer{
		store:         store,
		batcher:       batcher,
		pseudonymizer: pseudo,
	}

	raw, err := json.Marshal(map[string]interface{}{
		"value": map[string]interface{}{
			"userId": "user_clerk_1",
			"email":  "alice@example.com",
			"amount": 1200,
			"sku":    "SKU-1",
		},
	})
	if err != nil {
		t.Fatalf("failed to marshal test payload: %v", err)
	}

	if !consumer.processMessage(kafka.Message{Topic: "order.created", Value: raw, Time: time.Now().UTC()}) {
		t.Fatalf("expected message to be accepted")
	}
	if batcher.QueueLength() != 1 {
		t.Fatalf("expected 1 enqueued event, got %d", batcher.QueueLength())
	}

	evt := <-batcher.queue
	wantID := pseudo.Pseudonymize("user_clerk_1")
	if evt.UserID == nil || *evt.UserID != wantID {
		t.Fatalf("expected pseudonymized user id %q, got %v", wantID, evt.UserID)
	}
	if _, exists := evt.Metadata["email"]; exists {
		t.Fatalf("expected email stripped from event metadata")
	}
	if evt.Metadata["userId"] != wantID {
		t.Fatalf("expected metadata userId pseudonymized, got %v", evt.Metadata["userId"])
	}
	if evt.Metadata["sku"] != "SKU-1" {
		t.Fatalf("expected non-PII field preserved, got %v", evt.Metadata["sku"])
	}
}

func TestProcessMessageErasureTopicNotEnqueued(t *testing.T) {
	if !isUserErasureTopic("user.deletion_requested") || !isUserErasureTopic("user.deleted") {
		t.Fatalf("expected erasure topics to be registered")
	}
	if isUserErasureTopic("order.created") {
		t.Fatalf("expected order.created not to be treated as erasure topic")
	}

	store := metrics.NewStore()
	batcher := NewBatcher(nil, nil, 10, time.Second, 10)
	consumer := &KafkaConsumer{store: store, batcher: batcher}

	raw, err := json.Marshal(map[string]interface{}{
		"value": map[string]interface{}{
			"authUserId": "user_clerk_1",
			"data":       map[string]interface{}{"email": "alice@example.com"},
		},
	})
	if err != nil {
		t.Fatalf("failed to marshal erasure payload: %v", err)
	}

	if !consumer.processMessage(kafka.Message{Topic: "user.deletion_requested", Value: raw, Time: time.Now().UTC()}) {
		t.Fatalf("expected erasure event to be acknowledged")
	}
	if batcher.QueueLength() != 0 {
		t.Fatalf("expected erasure event not to be enqueued, queue=%d", batcher.QueueLength())
	}
}
