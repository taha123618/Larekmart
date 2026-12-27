package outbox

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type fakeStore struct {
	mu        sync.Mutex
	pending   []Record
	published []string
	failed    []string
}

func (s *fakeStore) ClaimBatch(_ context.Context, batchSize int, _ string, _ time.Duration) ([]Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if batchSize > len(s.pending) {
		batchSize = len(s.pending)
	}
	claimed := append([]Record(nil), s.pending[:batchSize]...)
	s.pending = s.pending[batchSize:]
	return claimed, nil
}

func (s *fakeStore) MarkPublished(_ context.Context, id, _ string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.published = append(s.published, id)
	return true, nil
}

func (s *fakeStore) MarkFailed(_ context.Context, id, _, _ string, _ time.Duration) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.failed = append(s.failed, id)
	return nil
}

func (s *fakeStore) CountPending(_ context.Context) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return int64(len(s.pending)), nil
}

type fakePublisher struct {
	mu      sync.Mutex
	failFor string
	calls   []publishCall
}

type publishCall struct {
	topic   string
	key     string
	payload []byte
	headers map[string]string
}

func (p *fakePublisher) Publish(_ context.Context, topic, key string, payload []byte, headers map[string]string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.failFor == topic {
		return errors.New("broker unavailable")
	}
	p.calls = append(p.calls, publishCall{topic: topic, key: key, payload: payload, headers: headers})
	return nil
}

func TestRelay_PublishesAndMarksPublished(t *testing.T) {
	store := &fakeStore{pending: []Record{
		{
			ID:           "ob_1",
			Topic:        "email.dispatch",
			Payload:      []byte(`{"email":"a@example.com"}`),
			Headers:      map[string]string{"x-event-id": "ob_1"},
			PartitionKey: "user_1",
			Attempts:     1,
			MaxAttempts:  10,
		},
	}}
	pub := &fakePublisher{}
	relay := NewRelay(RelayOptions{
		ServiceName: "notification-service",
		Store:       store,
		Publisher:   pub,
		WorkerID:    "test-worker",
		Interval:    10 * time.Millisecond,
	})

	n, err := relay.SweepOnce(context.Background())
	if err != nil {
		t.Fatalf("SweepOnce returned error: %v", err)
	}
	if n != 1 {
		t.Fatalf("expected 1 published event, got %d", n)
	}
	if len(store.published) != 1 || store.published[0] != "ob_1" {
		t.Fatalf("expected ob_1 marked published, got %v", store.published)
	}
	if len(pub.calls) != 1 {
		t.Fatalf("expected 1 publish call, got %d", len(pub.calls))
	}
	call := pub.calls[0]
	if call.topic != "email.dispatch" || call.key != "user_1" {
		t.Fatalf("unexpected publish target: topic=%q key=%q", call.topic, call.key)
	}
	if call.headers["x-outbox-service"] != "notification-service" {
		t.Fatalf("expected x-outbox-service header, got %v", call.headers)
	}
	if call.headers["x-outbox-mechanism"] != "polling" {
		t.Fatalf("expected x-outbox-mechanism=polling, got %v", call.headers)
	}
}

func TestRelay_MarksFailedOnPublishError(t *testing.T) {
	store := &fakeStore{pending: []Record{
		{ID: "ob_2", Topic: "email.dispatch", Payload: []byte(`{}`), Attempts: 1, MaxAttempts: 10},
	}}
	pub := &fakePublisher{failFor: "email.dispatch"}
	relay := NewRelay(RelayOptions{
		ServiceName: "notification-service",
		Store:       store,
		Publisher:   pub,
		WorkerID:    "test-worker",
	})

	n, err := relay.SweepOnce(context.Background())
	if err != nil {
		t.Fatalf("SweepOnce returned error: %v", err)
	}
	if n != 0 {
		t.Fatalf("expected 0 published events, got %d", n)
	}
	if len(store.failed) != 1 || store.failed[0] != "ob_2" {
		t.Fatalf("expected ob_2 marked failed, got %v", store.failed)
	}
	if len(store.published) != 0 {
		t.Fatalf("expected nothing marked published, got %v", store.published)
	}
}

func TestDerivePartitionKey_PriorityOrder(t *testing.T) {
	key := derivePartitionKey(map[string]any{
		"userId":    "user_1",
		"productId": "prod_1",
		"sellerId":  "seller_1",
	})
	if key != "seller_1" {
		t.Fatalf("expected seller_1 (higher priority than productId/userId), got %q", key)
	}
	if got := derivePartitionKey(map[string]any{"email": "a@example.com"}); got != "" {
		t.Fatalf("expected empty partition key for unknown fields, got %q", got)
	}
}

func TestRelay_StartAndStop(t *testing.T) {
	store := &fakeStore{}
	pub := &fakePublisher{}
	relay := NewRelay(RelayOptions{
		ServiceName: "notification-service",
		Store:       store,
		Publisher:   pub,
		WorkerID:    "test-worker",
		Interval:    5 * time.Millisecond,
	})
	ctx, cancel := context.WithCancel(context.Background())
	relay.Start(ctx)
	relay.Trigger()
	cancel()
	relay.Stop()
}
