package db

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/taha123618/Larekmart/apps/analytic-service/internal/models"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/privacy"
)

func TestClickHouseClient(t *testing.T) {
	// Mock ClickHouse HTTP Server
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ping" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("Ok.\n"))
			return
		}

		// Insert or query endpoint
		if r.Method == http.MethodPost && r.URL.Query().Get("query") != "" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(""))
			return
		}

		// Query execution endpoint
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{
			"meta": [{"name": "date_str", "type": "String"}, {"name": "total_revenue", "type": "Float64"}, {"name": "total_events", "type": "UInt64"}],
			"data": [
				{"date_str": "2026-10-30", "total_revenue": 1500.50, "total_events": 10}
			],
			"rows": 1
		}`))
	}))
	defer server.Close()

	ch, err := NewClickHouseClient(server.URL + "/analytics_db")
	if err != nil {
		t.Fatalf("failed to initialize clickhouse client: %v", err)
	}

	ctx := context.Background()

	// 1. Test Ping
	if err := ch.Ping(ctx); err != nil {
		t.Errorf("expected successful ping, got: %v", err)
	}

	// 2. Test GetDailyAnalytics
	analytics, err := ch.GetDailyAnalytics(ctx, 7)
	if err != nil {
		t.Fatalf("expected successful daily analytics, got: %v", err)
	}
	if len(analytics) != 1 {
		t.Fatalf("expected 1 analytics entry, got %d", len(analytics))
	}
	if analytics[0].TotalRevenue != 1500.50 {
		t.Errorf("expected 1500.50 revenue, got %.2f", analytics[0].TotalRevenue)
	}
	if analytics[0].TotalOrders != 10 {
		t.Errorf("expected 10 orders, got %d", analytics[0].TotalOrders)
	}

	// 3. Test InsertEventsBatch
	amt := 99.99
	uid := "user_ch_123"
	events := []models.BufferedAnalyticsEvent{
		{
			EventType: "order.created",
			UserID:    &uid,
			Amount:    &amt,
			Metadata:  map[string]interface{}{"order_id": "ord_999"},
			CreatedAt: time.Now(),
		},
	}
	inserted, err := ch.InsertEventsBatch(ctx, events)
	if err != nil {
		t.Fatalf("expected successful batch insert, got: %v", err)
	}
	if inserted != 1 {
		t.Errorf("expected 1 inserted event, got %d", inserted)
	}
}

func TestClickHouseInsertPseudonymizesAtBoundary(t *testing.T) {
	var captured string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		captured = r.URL.Query().Get("query") + "\n" + string(body)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	ch, err := NewClickHouseClient(server.URL + "/analytics_db")
	if err != nil {
		t.Fatalf("failed to initialize clickhouse client: %v", err)
	}

	uid := "user_raw_9"
	events := []models.BufferedAnalyticsEvent{
		{
			EventType: "order.created",
			UserID:    &uid,
			Metadata: map[string]interface{}{
				"userId":  "user_raw_9",
				"email":   "alice@example.com",
				"orderId": "ord_1",
			},
			CreatedAt: time.Now().UTC(),
		},
	}

	if _, err := ch.InsertEventsBatch(context.Background(), events); err != nil {
		t.Fatalf("expected successful batch insert, got: %v", err)
	}
	if strings.Contains(captured, "user_raw_9") || strings.Contains(captured, "alice@example.com") {
		t.Fatalf("expected raw identifier and PII to be scrubbed before ClickHouse write: %s", captured)
	}
	if !strings.Contains(captured, privacy.PseudonymPrefix) {
		t.Fatalf("expected pseudonymized identifier in ClickHouse row: %s", captured)
	}
	if !strings.Contains(captured, "ord_1") {
		t.Fatalf("expected non-PII orderId to be preserved: %s", captured)
	}
}

func TestClickHouseAnonymizeUserEvents(t *testing.T) {
	var (
		mu     sync.Mutex
		bodies []string
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(body))
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(""))
	}))
	defer server.Close()

	ch, err := NewClickHouseClient(server.URL + "/analytics_db")
	if err != nil {
		t.Fatalf("failed to initialize clickhouse client: %v", err)
	}
	ctx := context.Background()

	// Unsafe identifiers must be rejected without issuing a mutation.
	if err := ch.AnonymizeUserEvents(ctx, []string{"", "bad'id", "x; DROP TABLE analytics_events"}); err != nil {
		t.Fatalf("expected unsafe identifiers to be skipped, got: %v", err)
	}
	if len(bodies) != 0 {
		t.Fatalf("expected no ClickHouse request for unsafe identifiers, got %d", len(bodies))
	}

	pseudo := privacy.NewPseudonymizer("test-secret").Pseudonymize("user_1")
	if err := ch.AnonymizeUserEvents(ctx, []string{pseudo, "user_1"}); err != nil {
		t.Fatalf("expected anonymization to succeed, got: %v", err)
	}
	if len(bodies) != 1 {
		t.Fatalf("expected exactly 1 mutation request, got %d", len(bodies))
	}
	query := bodies[0]
	if !strings.HasPrefix(query, "ALTER TABLE analytics_db.analytics_events UPDATE user_id = 'deleted-user'") {
		t.Errorf("unexpected mutation query: %s", query)
	}
	if !strings.Contains(query, "WHERE user_id IN ('"+pseudo+"', 'user_1')") {
		t.Errorf("expected pseudonymized and legacy identifiers in IN-list, got: %s", query)
	}
}
