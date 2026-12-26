package ingestion

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/segmentio/kafka-go"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/cache"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/metrics"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/models"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/observability"
	"github.com/taha123618/Larekmart/apps/analytic-service/internal/privacy"
)

var SubscribedTopics = []string{
	"payment.successful",
	"payment-successful",
	"payment.failed",
	"payment.refund.succeeded",
	"order.created",
	"order-successful",
	"order.updated",
	"order.cancelled",
	"user.created",
	"user.registered",
	"email-successful",
	"product.created",
	"product.updated",
	"product.deleted",
	"product.viewed",
	"pricing.price.updated",
	"pricing.quote_created",
	"inventory.stock.sold",
	"inventory.low_stock",
	"inventory.restocked",
	"inventory.adjusted",
	"cart.created",
	"cart.updated",
	"cart.merged",
	"cart.expired",
	"cart.cleared",
	"media.uploaded",
	"media.processed",
	"media.deleted",
	"review.created",
	"review.updated",
	"review.deleted",
	"wishlist.item_added",
	"wishlist.item_removed",
	"wishlist.cleared",
	"promotion.coupon_applied",
	"promotion.discount_applied",
	"promotion.campaign_created",
	"promotion.redeemed",
	"tax.calculated",
	"tax.quote_created",
	"tax.exempted",
	"shipment.created",
	"shipment.label_created",
	"shipment.shipped",
	"shipment.in_transit",
	"shipment.out_for_delivery",
	"shipment.delivered",
	"shipment.cancelled",
	"shipment.failed",
	"tracking.updated",
	"return.requested",
	"return.approved",
	"return.inspected",
	"return.completed",
	"return.rejected",
	"vendor.registered",
	"vendor.verified",
	"vendor.suspended",
	"vendor.escrow.credited",
	"vendor.escrow.released",
	"vendor.payout.requested",
	"vendor.payout.completed",
	"seller.created",
	"seller.activated",
	"seller.suspended",
	"commission.calculated",
	"commission.accrued",
	"commission.adjusted",
	"commission.reversed",
	"payout.scheduled",
	"payout.processing",
	"payout.completed",
	"payout.failed",
	"payout.reconciled",
	"dispute.created",
	"dispute.opened",
	"dispute.resolved",
	"support.ticket.created",
	"support.ticket.assigned",
	"support.ticket.updated",
	"support.ticket.resolved",
	"user.deletion_requested",
	"user.deleted",
}

// userErasureTopics carry GDPR erasure requests and must scrub existing analytics
// rows instead of being persisted as telemetry events.
var userErasureTopics = map[string]struct{}{
	"user.deletion_requested": {},
	"user.deleted":            {},
}

func isUserErasureTopic(topic string) bool {
	_, ok := userErasureTopics[topic]
	return ok
}

// KafkaConsumer coordinates continuous topic consumption without event-loop starvation.
type KafkaConsumer struct {
	reader        *kafka.Reader
	store         *metrics.Store
	batcher       *EventBatcher
	redisClient   *cache.RedisClient
	pseudonymizer *privacy.Pseudonymizer
	workerCount   int
	cancel        context.CancelFunc
	wg            sync.WaitGroup
}

// SetRedisClient wires the Redis cache client for HyperLogLog unique view tracking.
func (c *KafkaConsumer) SetRedisClient(redisClient *cache.RedisClient) {
	c.redisClient = redisClient
}

// SetPseudonymizer wires the keyed pseudonymizer used before any analytics
// payload leaves the ingestion boundary.
func (c *KafkaConsumer) SetPseudonymizer(pseudonymizer *privacy.Pseudonymizer) {
	if pseudonymizer != nil {
		c.pseudonymizer = pseudonymizer
	}
}

func (c *KafkaConsumer) resolvedPseudonymizer() *privacy.Pseudonymizer {
	if c.pseudonymizer != nil {
		return c.pseudonymizer
	}
	return privacy.DefaultPseudonymizer()
}

// NewKafkaConsumer initializes a segmentio/kafka-go reader subscribing to all domain streams.
func NewKafkaConsumer(brokers []string, groupID string, store *metrics.Store, batcher *EventBatcher, workerCount int) *KafkaConsumer {
	if workerCount <= 0 {
		workerCount = 1
	}

	reader := kafka.NewReader(kafka.ReaderConfig{
		Brokers:        brokers,
		GroupID:        groupID,
		GroupTopics:    SubscribedTopics,
		MinBytes:       10e3, // 10KB
		MaxBytes:       10e6, // 10MB
		CommitInterval: 1 * time.Second,
		StartOffset:    kafka.LastOffset,
	})

	return &KafkaConsumer{
		reader:      reader,
		store:       store,
		batcher:     batcher,
		workerCount: workerCount,
	}
}

// Start launches a single ordered reader loop per KafkaReader to prevent out-of-order offset commits.
func (c *KafkaConsumer) Start(ctx context.Context) {
	loopCtx, cancel := context.WithCancel(ctx)
	c.cancel = cancel

	// Enforce 1 loop per shared *kafka.Reader so CommitMessages never commits out-of-order offsets
	const workers = 1

	for i := 0; i < workers; i++ {
		c.wg.Add(1)
		go c.consumeLoop(loopCtx, i)
	}

	log.Info("KafkaConsumer background ingestion loops started", map[string]interface{}{
		"topicsCount": len(SubscribedTopics),
		"workerCount": workers,
	})
}

func (c *KafkaConsumer) consumeLoop(ctx context.Context, workerID int) {
	defer c.wg.Done()

	for {
		select {
		case <-ctx.Done():
			log.Info("Kafka consumer loop shutting down", map[string]interface{}{"workerID": workerID})
			return
		default:
		}

		msg, err := c.reader.FetchMessage(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Warn("Kafka fetch message error (retrying):", map[string]interface{}{
				"error":    err.Error(),
				"workerID": workerID,
			})
			time.Sleep(200 * time.Millisecond)
			continue
		}

		if !c.processMessage(msg) {
			// Batcher channel full: backpressure and retry without committing offset prematurely
			log.Warn("Analytics batcher buffer saturated; applying backpressure before offset commit", map[string]interface{}{
				"topic":  msg.Topic,
				"offset": msg.Offset,
			})
			select {
			case <-ctx.Done():
				return
			case <-time.After(100 * time.Millisecond):
			}
			continue
		}

		// Commit offset only after event is safely accepted by batcher
		_ = c.reader.CommitMessages(ctx, msg)
	}
}

// stripConfluentWireHeader strips the 5-byte Confluent/Karapace Schema Registry wire
// header ([0x00 magic byte][4-byte big-endian schema ID]) when present so Go consumers
// seamlessly decode wire-format messages produced by Node.js or Karapace-enabled writers.
func stripConfluentWireHeader(raw []byte) []byte {
	if len(raw) >= 5 && raw[0] == 0x00 {
		return raw[5:]
	}
	return raw
}

func (c *KafkaConsumer) processMessage(msg kafka.Message) bool {
	observability.EventsConsumedTotal.WithLabelValues(msg.Topic).Inc()

	var envelope struct {
		Value json.RawMessage `json:"value"`
	}

	raw := stripConfluentWireHeader(msg.Value)
	var payloadBytes []byte

	// Unpack { value: ... } envelope convention
	if err := json.Unmarshal(raw, &envelope); err == nil && len(envelope.Value) > 0 {
		payloadBytes = envelope.Value
	} else {
		payloadBytes = raw
	}

	var parsed map[string]interface{}
	if err := json.Unmarshal(payloadBytes, &parsed); err != nil {
		parsed = map[string]interface{}{"raw": string(payloadBytes)}
	}

	rawUserID := extractUserID(parsed)
	amount := extractAmount(parsed)
	createdAt := msg.Time
	if createdAt.IsZero() {
		createdAt = time.Now()
	}

	// Drop synthetic canary prober events to prevent skewing analytics & revenue KPIs
	if isSyntheticProbe(msg, parsed, rawUserID) {
		return true
	}

	// GDPR erasure events scrub existing rows and are never stored as telemetry.
	if isUserErasureTopic(msg.Topic) {
		c.handleUserErasure(parsed)
		return true
	}

	// Pseudonymize direct identifiers and strip PII before anything is recorded
	// in memory, Redis, ClickHouse, or PostgreSQL.
	pseudo := c.resolvedPseudonymizer()
	sanitized := pseudo.SanitizePayload(parsed)
	userID := rawUserID
	if rawUserID != nil {
		pseudonymized := pseudo.Pseudonymize(*rawUserID)
		userID = &pseudonymized
	}

	// 1. Instantly update lock-free in-memory KPI counters
	c.store.RecordEvent(msg.Topic, userID, amount, sanitized, createdAt)

	// 1b. Buffer product.viewed unique visitor counts into Redis HyperLogLog
	if msg.Topic == "product.viewed" && c.redisClient != nil {
		c.trackProductViewHLL(sanitized, userID, createdAt)
	}

	// 2. Enqueue to high-throughput batcher channel (return false on full buffer for backpressure)
	return c.batcher.Enqueue(models.BufferedAnalyticsEvent{
		EventType: msg.Topic,
		UserID:    userID,
		Amount:    &amount,
		Metadata:  sanitized,
		CreatedAt: createdAt,
	})
}

// handleUserErasure scrubs analytics rows for every identifier carried by a
// user deletion event, covering both pseudonymized tokens and legacy raw IDs.
func (c *KafkaConsumer) handleUserErasure(payload map[string]interface{}) {
	rawIdentifiers := privacy.ExtractDeletionIdentifiers(payload)
	if len(rawIdentifiers) == 0 {
		return
	}

	pseudo := c.resolvedPseudonymizer()
	candidates := make([]string, 0, len(rawIdentifiers)*2)
	seen := make(map[string]struct{}, len(rawIdentifiers)*2)
	add := func(id string) {
		if id == "" {
			return
		}
		if _, dup := seen[id]; dup {
			return
		}
		seen[id] = struct{}{}
		candidates = append(candidates, id)
	}
	for _, id := range rawIdentifiers {
		// Pseudonymized token matches rows written after pseudonymization hardening.
		add(pseudo.Pseudonymize(id))
		// Raw identifier matches legacy rows written before hardening.
		add(id)
	}

	if c.batcher == nil {
		log.Warn("Cannot anonymize analytics events: batcher not configured", map[string]interface{}{
			"identifierCount": len(candidates),
		})
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := c.batcher.AnonymizeUserEvents(ctx, candidates); err != nil {
		log.Warn("Failed to anonymize analytics events for erased user", map[string]interface{}{
			"identifierCount": len(candidates),
			"error":           err.Error(),
		})
	}
}

func (c *KafkaConsumer) trackProductViewHLL(payload map[string]interface{}, userID *string, createdAt time.Time) {
	entityType := extractStringField(payload, "entityType", "entity_type")
	if entityType == "" {
		entityType = "product"
	}
	entityID := extractStringField(payload, "productId", "product_id", "entityId", "entity_id", "id")
	visitorID := extractStringField(payload, "visitorId", "visitor_id")
	if visitorID == "" && userID != nil {
		visitorID = *userID
	}
	if visitorID == "" {
		visitorID = extractStringField(payload, "sessionId", "session_id")
	}
	if entityID == "" || visitorID == "" {
		return
	}

	day := extractStringField(payload, "day")
	if day == "" {
		day = createdAt.UTC().Format("2006-01-02")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.redisClient.TrackUniqueView(ctx, entityType, entityID, visitorID, day); err != nil {
		log.Warn("Failed to track unique product view in Redis HLL", map[string]interface{}{
			"entityType": entityType,
			"entityId":   entityID,
			"error":      err.Error(),
		})
	}
}

func extractStringField(payload map[string]interface{}, keys ...string) string {
	for _, k := range keys {
		if val, exists := payload[k]; exists && val != nil {
			str := fmt.Sprintf("%v", val)
			if str != "" && str != "<nil>" {
				return str
			}
		}
	}
	return ""
}

func extractUserID(payload map[string]interface{}) *string {
	keys := []string{"userId", "user_id", "vendorId", "sellerId", "customer_id"}
	for _, k := range keys {
		if val, exists := payload[k]; exists && val != nil {
			str := fmt.Sprintf("%v", val)
			return &str
		}
	}
	return nil
}

func isSyntheticProbe(msg kafka.Message, payload map[string]interface{}, userID *string) bool {
	if userID != nil && *userID == "usr_synthetic_canary_daemon" {
		return true
	}
	for _, h := range msg.Headers {
		if h.Key == "x-synthetic-probe" && string(h.Value) == "true" {
			return true
		}
	}
	if val, ok := payload["isSynthetic"]; ok && val == true {
		return true
	}
	if val, ok := payload["x-synthetic-probe"]; ok && (val == true || val == "true") {
		return true
	}
	return false
}

func extractAmount(payload map[string]interface{}) float64 {
	keys := []string{"amount", "total", "price", "revenue", "tax_amount", "discountAmount", "refundAmount", "payoutAmount", "shippingRateAmount"}
	for _, k := range keys {
		if val, exists := payload[k]; exists && val != nil {
			switch num := val.(type) {
			case float64:
				return num
			case int:
				return float64(num)
			case int64:
				return float64(num)
			}
		}
	}
	return 0.0
}

// Close gracefully terminates the consumer reader and awaits completion.
func (c *KafkaConsumer) Close() error {
	if c.cancel != nil {
		c.cancel()
	}
	c.wg.Wait()
	if c.reader != nil {
		return c.reader.Close()
	}
	return nil
}
