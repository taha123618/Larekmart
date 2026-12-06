package cache

import (
	"context"
	"testing"
)

func TestRedisClientHLLFallbackUniqueViews(t *testing.T) {
	ctx := context.Background()
	var client *RedisClient // nil client exercises in-memory HLL fallback

	_ = client.TrackUniqueView(ctx, "product", "prod-1", "usr-a", "2026-12-01")
	_ = client.TrackUniqueView(ctx, "product", "prod-1", "usr-a", "2026-12-01")
	_ = client.TrackUniqueView(ctx, "product", "prod-1", "usr-b", "2026-12-01")
	_ = client.TrackUniqueView(ctx, "product", "prod-1", "usr-b", "2026-12-02")
	_ = client.TrackUniqueView(ctx, "product", "prod-1", "usr-c", "2026-12-02")

	day1, err := client.GetUniqueViews(ctx, "product", "prod-1", "2026-12-01")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if day1 != 2 {
		t.Fatalf("expected 2 unique views on day 1, got %d", day1)
	}

	merged, err := client.GetUniqueViews(ctx, "product", "prod-1", "2026-12-01", "2026-12-02")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if merged != 3 {
		t.Fatalf("expected 3 merged unique views across two days, got %d", merged)
	}
}
