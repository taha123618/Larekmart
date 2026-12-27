package privacy

import (
	"strings"
	"testing"
)

func TestPseudonymizeDeterministicAndKeyed(t *testing.T) {
	a := NewPseudonymizer("secret-key-a")
	b := NewPseudonymizer("secret-key-b")

	first := a.Pseudonymize("user_2abc123")
	second := a.Pseudonymize(" user_2abc123 ")
	if first != second {
		t.Fatalf("expected deterministic pseudonym, got %q vs %q", first, second)
	}
	if !strings.HasPrefix(first, PseudonymPrefix) || len(first) != len(PseudonymPrefix)+64 {
		t.Fatalf("expected %s prefix + 64 hex chars, got %q", PseudonymPrefix, first)
	}
	if a.Pseudonymize("user_other") == first {
		t.Fatalf("distinct identifiers must not collide")
	}
	if b.Pseudonymize("user_2abc123") == first {
		t.Fatalf("pseudonym must be keyed: different secrets produced identical tokens")
	}
	if got := a.Pseudonymize("   "); got != "" {
		t.Fatalf("expected empty pseudonym for blank identifier, got %q", got)
	}
}

func TestPseudonymizeIdempotent(t *testing.T) {
	p := NewPseudonymizer("secret-key-a")
	once := p.Pseudonymize("user_2abc123")
	if twice := p.Pseudonymize(once); twice != once {
		t.Fatalf("expected already-pseudonymized value to pass through, got %q", twice)
	}
}

func TestSanitizePayloadDropsPIIAndPseudonymizesIdentifiers(t *testing.T) {
	p := NewPseudonymizer("secret-key-a")
	raw := map[string]interface{}{
		"userId":       "user_raw_1",
		"auth_user_id": "user_clerk_1",
		"sessionId":    "sess_123",
		"productId":    "prod_42", // entity id must be preserved
		"name":         "Cool Sneakers",
		"email":        "alice@example.com",
		"phone":        "+15550001111",
		"ip_address":   "203.0.113.9",
		"postal_code":  "78701",
		"firstName":    "Alice",
		"amount":       25000,
		"data": map[string]interface{}{
			"email":  "nested@example.com",
			"userId": "user_raw_1",
			"items": []interface{}{
				map[string]interface{}{
					"sku":        "SKU-1",
					"customerId": "user_raw_1",
					"address":    "1 Main St",
				},
			},
		},
	}

	sanitized := p.SanitizePayload(raw)

	for _, forbidden := range []string{"email", "phone", "ip_address", "postal_code", "firstName"} {
		if _, exists := sanitized[forbidden]; exists {
			t.Errorf("expected PII key %q to be dropped", forbidden)
		}
	}
	if sanitized["userId"] != p.Pseudonymize("user_raw_1") {
		t.Errorf("expected userId to be pseudonymized, got %v", sanitized["userId"])
	}
	if sanitized["auth_user_id"] != p.Pseudonymize("user_clerk_1") {
		t.Errorf("expected auth_user_id to be pseudonymized, got %v", sanitized["auth_user_id"])
	}
	if sanitized["productId"] != "prod_42" {
		t.Errorf("expected entity identifier productId to be preserved, got %v", sanitized["productId"])
	}
	if sanitized["name"] != "Cool Sneakers" {
		t.Errorf("expected non-PII product name to be preserved, got %v", sanitized["name"])
	}
	if sanitized["amount"] != 25000 {
		t.Errorf("expected numeric amount to be preserved, got %v", sanitized["amount"])
	}

	nested, ok := sanitized["data"].(map[string]interface{})
	if !ok {
		t.Fatalf("expected nested data map to be preserved")
	}
	if _, exists := nested["email"]; exists {
		t.Errorf("expected nested PII key to be dropped")
	}
	if nested["userId"] != p.Pseudonymize("user_raw_1") {
		t.Errorf("expected nested userId to be pseudonymized, got %v", nested["userId"])
	}
	items, ok := nested["items"].([]interface{})
	if !ok || len(items) != 1 {
		t.Fatalf("expected nested items slice to be preserved")
	}
	item, _ := items[0].(map[string]interface{})
	if item["sku"] != "SKU-1" {
		t.Errorf("expected nested sku to be preserved, got %v", item["sku"])
	}
	if item["customerId"] != p.Pseudonymize("user_raw_1") {
		t.Errorf("expected nested customerId to be pseudonymized, got %v", item["customerId"])
	}
	if _, exists := item["address"]; exists {
		t.Errorf("expected nested address PII key to be dropped")
	}

	// Original payload must never be mutated.
	if raw["email"] != "alice@example.com" {
		t.Errorf("expected original payload map to remain untouched")
	}
}

func TestSanitizePayloadNilAndDepth(t *testing.T) {
	p := NewPseudonymizer("secret-key-a")
	if got := p.SanitizePayload(nil); len(got) != 0 {
		t.Fatalf("expected empty map for nil payload, got %v", got)
	}

	deep := map[string]interface{}{"leaf": "value"}
	for i := 0; i < maxSanitizeDepth+2; i++ {
		deep = map[string]interface{}{"next": deep}
	}
	out := p.SanitizePayload(deep)
	if out == nil {
		t.Fatalf("expected sanitized map for deep payload")
	}
}

func TestExtractDeletionIdentifiers(t *testing.T) {
	payload := map[string]interface{}{
		"userId":     "internal-uuid-1",
		"authUserId": "user_clerk_1",
		"eventId":    "evt_123",
		"data": map[string]interface{}{
			"email":      "alice@example.com",
			"authUserId": " user_clerk_1 ",
		},
	}
	ids := ExtractDeletionIdentifiers(payload)
	want := []string{"user_clerk_1", "internal-uuid-1", "alice@example.com"}
	if len(ids) != len(want) {
		t.Fatalf("expected %v, got %v", want, ids)
	}
	for i := range want {
		if ids[i] != want[i] {
			t.Fatalf("expected %v, got %v", want, ids)
		}
	}

	if got := ExtractDeletionIdentifiers(nil); len(got) != 0 {
		t.Fatalf("expected empty identifiers for nil payload, got %v", got)
	}
}
