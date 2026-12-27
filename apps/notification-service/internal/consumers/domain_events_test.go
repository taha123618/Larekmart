package consumers

import (
	"encoding/json"
	"testing"

	"github.com/taha123618/Larekmart/apps/notification-service/internal/models"
)

func TestExtractOrComputeEventID(t *testing.T) {
	// 1. Explicit eventId field
	payload1 := map[string]interface{}{"eventId": "evt_custom_123"}
	id1 := extractOrComputeEventID("order.created", nil, nil, payload1)
	if id1 != "evt_custom_123" {
		t.Errorf("expected evt_custom_123, got %s", id1)
	}

	// 2. Fallback to id field
	payload2 := map[string]interface{}{"id": "order_999"}
	id2 := extractOrComputeEventID("order.created", nil, nil, payload2)
	if id2 != "order.created:order_999" {
		t.Errorf("expected order.created:order_999, got %s", id2)
	}

	// 3. Deterministic sha256 hash fallback
	payload3 := map[string]interface{}{"amount": 5900}
	rawJSON, _ := json.Marshal(payload3)
	id3a := extractOrComputeEventID("order.created", []byte("key1"), rawJSON, payload3)
	id3b := extractOrComputeEventID("order.created", []byte("key1"), rawJSON, payload3)

	if id3a == "" {
		t.Error("expected non-empty deterministic hash")
	}
	if id3a != id3b {
		t.Errorf("expected identical hashes for same input, got %s vs %s", id3a, id3b)
	}
}

func TestExtractSourceService(t *testing.T) {
	tests := []struct {
		topic string
		want  string
	}{
		{"user.created", "auth-service"},
		{"user.deleted", "auth-service"},
		{"user.deletion_requested", "user-service"},
		{"order.created", "order-service"},
		{"payment.successful", "payment-service"},
		{"product.created", "product-service"},
		{"vendor.registered", "vendor-service"},
		{"seller.created", "seller-service"},
		{"shipping.tracking.updated", "shipping-service"},
		{"tracking.updated", "shipping-service"},
		{"shipment.in_transit", "shipping-service"},
		{"shipment.delivered", "shipping-service"},
		{"chat.message.created", "chat-service"},
		{"chat.message.reported", "chat-service"},
		{"chat.conversation.created", "chat-service"},
		{"custom.event", "unknown"},
	}

	for _, tt := range tests {
		if got := extractSourceService(tt.topic); got != tt.want {
			t.Errorf("extractSourceService(%q) = %q, want %q", tt.topic, got, tt.want)
		}
	}
}

func TestExtractDeletionUserIDs(t *testing.T) {
	payload := map[string]interface{}{
		"authUserId": "user_clerk_1",
		"userId":     "internal-uuid-1",
		"data": map[string]interface{}{
			"authUserId": "user_clerk_1",
			"userId":     "internal-uuid-1",
			"email":      "alice@example.com",
		},
	}
	ids := extractDeletionUserIDs(payload)
	want := []string{"user_clerk_1", "internal-uuid-1", "alice@example.com"}
	if len(ids) != len(want) {
		t.Fatalf("expected %d identifiers, got %d: %v", len(want), len(ids), ids)
	}
	for i, w := range want {
		if ids[i] != w {
			t.Errorf("identifier[%d] = %q, want %q", i, ids[i], w)
		}
	}

	// Legacy user.deleted payload carries the Clerk id in userId.
	legacy := extractDeletionUserIDs(map[string]interface{}{"userId": "user_clerk_2"})
	if len(legacy) != 1 || legacy[0] != "user_clerk_2" {
		t.Errorf("expected [user_clerk_2], got %v", legacy)
	}

	// Empty or non-string values are ignored.
	if got := extractDeletionUserIDs(map[string]interface{}{"userId": "  ", "id": 42}); len(got) != 0 {
		t.Errorf("expected no identifiers, got %v", got)
	}
}

func TestKafkaEnvelope_Unmarshal(t *testing.T) {
	envelopeJSON := `{"value":{"username":"johndoe","email":"john@example.com"}}`

	var envelope models.KafkaEnvelope
	err := json.Unmarshal([]byte(envelopeJSON), &envelope)
	if err != nil {
		t.Fatalf("failed to unmarshal Kafka envelope: %v", err)
	}

	if envelope.Value["username"] != "johndoe" {
		t.Errorf("expected username=johndoe, got %v", envelope.Value["username"])
	}
	if envelope.Value["email"] != "john@example.com" {
		t.Errorf("expected email=john@example.com, got %v", envelope.Value["email"])
	}
}
