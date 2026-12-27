// Package outbox implements the Go half of the shared Larekmart polling
// transactional outbox. It mirrors the contract and metrics of
// packages/kafka/src/outbox.ts + outbox-sql.ts so cross-language services share
// one outbox_events schema, one header convention (x-event-id,
// x-outbox-mechanism: polling), and one set of alerting metrics.
package outbox

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/segmentio/kafka-go"

	"github.com/taha123618/Larekmart/apps/notification-service/internal/observability"
)

const (
	DefaultMaxAttempts = 10
	DefaultInterval    = 2 * time.Second
	DefaultBatchSize   = 50
	DefaultLease       = 30 * time.Second
	DefaultRetryDelay  = 5 * time.Second
	DefaultMaxBatches  = 20
)

// partitionKeyFields mirrors PARTITION_KEY_FIELDS in packages/kafka/src/outbox.ts.
var partitionKeyFields = []string{
	"orderId",
	"paymentSessionId",
	"sessionId",
	"reservationId",
	"disputeId",
	"returnId",
	"payoutRequestId",
	"calculationId",
	"vendorId",
	"sellerId",
	"productId",
	"userId",
}

// DB is the subset of pgxpool.Pool / pgx.Tx used by the outbox so callers can
// enqueue either standalone or inside an existing transaction.
type DB interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// EventInput describes a domain event to persist in the outbox.
type EventInput struct {
	Topic        string
	Payload      map[string]any
	EventID      string
	Headers      map[string]string
	PartitionKey string
}

// Record is a claimed outbox row ready for publishing.
type Record struct {
	ID           string
	Topic        string
	Payload      []byte
	Headers      map[string]string
	PartitionKey string
	Attempts     int
	MaxAttempts  int
}

// Enqueue inserts a PENDING outbox row using the shared snake_case schema. Pass
// the service logger-free path to keep this callable inside business
// transactions.
func Enqueue(ctx context.Context, db DB, input EventInput) (string, error) {
	id := input.EventID
	if id == "" {
		id = "ob_" + uuid.NewString()
	}

	headers := make(map[string]string, len(input.Headers)+2)
	for k, v := range input.Headers {
		headers[k] = v
	}
	headers["x-event-id"] = id
	headers["x-outbox-mechanism"] = "polling"

	partitionKey := input.PartitionKey
	if partitionKey == "" {
		partitionKey = derivePartitionKey(input.Payload)
	}

	payloadJSON, err := json.Marshal(input.Payload)
	if err != nil {
		return "", fmt.Errorf("outbox: marshal payload: %w", err)
	}
	headersJSON, err := json.Marshal(headers)
	if err != nil {
		return "", fmt.Errorf("outbox: marshal headers: %w", err)
	}

	var pk any
	if partitionKey != "" {
		pk = partitionKey
	}

	_, err = db.Exec(ctx,
		`INSERT INTO outbox_events
		   (id, topic, payload, headers, partition_key, status, attempts, max_attempts)
		 VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, 'PENDING', 0, $6)`,
		id, input.Topic, string(payloadJSON), string(headersJSON), pk, DefaultMaxAttempts,
	)
	if err != nil {
		return "", fmt.Errorf("outbox: insert event: %w", err)
	}
	return id, nil
}

func derivePartitionKey(payload map[string]any) string {
	for _, field := range partitionKeyFields {
		value, ok := payload[field]
		if !ok {
			continue
		}
		switch v := value.(type) {
		case string:
			if v != "" {
				return v
			}
		case float64:
			return fmt.Sprintf("%g", v)
		case int:
			return fmt.Sprintf("%d", v)
		case int64:
			return fmt.Sprintf("%d", v)
		case json.Number:
			return v.String()
		}
	}
	return ""
}

// Store abstracts persistence so the relay can be unit tested without Postgres.
type Store interface {
	ClaimBatch(ctx context.Context, batchSize int, workerID string, lease time.Duration) ([]Record, error)
	MarkPublished(ctx context.Context, id, workerID string) (bool, error)
	MarkFailed(ctx context.Context, id, workerID, errMsg string, retryDelay time.Duration) error
	CountPending(ctx context.Context) (int64, error)
}

// PostgresStore implements Store against the shared outbox_events table.
type PostgresStore struct {
	db DB
}

func NewPostgresStore(db DB) *PostgresStore {
	return &PostgresStore{db: db}
}

func (s *PostgresStore) ClaimBatch(ctx context.Context, batchSize int, workerID string, lease time.Duration) ([]Record, error) {
	rows, err := s.db.Query(ctx,
		`WITH due AS (
		   SELECT id
		   FROM outbox_events
		   WHERE status IN ('PENDING', 'PROCESSING')
		     AND (locked_until IS NULL OR locked_until <= NOW())
		   ORDER BY created_at ASC
		   LIMIT $1
		   FOR UPDATE SKIP LOCKED
		 )
		 UPDATE outbox_events o
		 SET status = 'PROCESSING',
		     locked_by = $2,
		     locked_until = NOW() + ($3::int * INTERVAL '1 millisecond'),
		     attempts = o.attempts + 1,
		     updated_at = NOW()
		 FROM due
		 WHERE o.id = due.id
		 RETURNING o.id, o.topic, o.payload, o.headers, o.partition_key,
		           o.attempts, o.max_attempts`,
		batchSize, workerID, lease.Milliseconds(),
	)
	if err != nil {
		return nil, fmt.Errorf("outbox: claim batch: %w", err)
	}
	defer rows.Close()

	var records []Record
	for rows.Next() {
		var (
			rec         Record
			headersJSON []byte
		)
		if err := rows.Scan(
			&rec.ID, &rec.Topic, &rec.Payload, &headersJSON,
			&rec.PartitionKey, &rec.Attempts, &rec.MaxAttempts,
		); err != nil {
			return nil, fmt.Errorf("outbox: scan claimed row: %w", err)
		}
		if len(headersJSON) > 0 {
			if err := json.Unmarshal(headersJSON, &rec.Headers); err != nil {
				rec.Headers = map[string]string{}
			}
		}
		records = append(records, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("outbox: iterate claimed rows: %w", err)
	}
	return records, nil
}

func (s *PostgresStore) MarkPublished(ctx context.Context, id, workerID string) (bool, error) {
	tag, err := s.db.Exec(ctx,
		`UPDATE outbox_events
		 SET status = 'PUBLISHED',
		     published_at = NOW(),
		     locked_by = NULL,
		     locked_until = NULL,
		     updated_at = NOW()
		 WHERE id = $1 AND status = 'PROCESSING' AND locked_by = $2`,
		id, workerID,
	)
	if err != nil {
		return false, fmt.Errorf("outbox: mark published: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

func (s *PostgresStore) MarkFailed(ctx context.Context, id, workerID, errMsg string, retryDelay time.Duration) error {
	if len(errMsg) > 2000 {
		errMsg = errMsg[:2000]
	}
	_, err := s.db.Exec(ctx,
		`UPDATE outbox_events
		 SET status = CASE
		       WHEN attempts >= max_attempts THEN 'FAILED'
		       ELSE 'PENDING'
		     END,
		     last_error = $3,
		     locked_by = NULL,
		     locked_until = CASE
		       WHEN attempts >= max_attempts THEN NULL
		       ELSE NOW() + ($4::int * INTERVAL '1 millisecond')
		     END,
		     updated_at = NOW()
		 WHERE id = $1 AND status = 'PROCESSING' AND locked_by = $2`,
		id, workerID, errMsg, retryDelay.Milliseconds(),
	)
	if err != nil {
		return fmt.Errorf("outbox: mark failed: %w", err)
	}
	return nil
}

func (s *PostgresStore) CountPending(ctx context.Context) (int64, error) {
	var count int64
	if err := s.db.QueryRow(ctx,
		`SELECT COUNT(*)::int
		 FROM outbox_events
		 WHERE status IN ('PENDING', 'PROCESSING')`,
	).Scan(&count); err != nil {
		return 0, fmt.Errorf("outbox: count pending: %w", err)
	}
	return count, nil
}

// Publisher delivers a payload to Kafka. Headers already include the outbox
// correlation headers.
type Publisher interface {
	Publish(ctx context.Context, topic, key string, payload []byte, headers map[string]string) error
}

// KafkaPublisher publishes to Kafka using the monorepo { "value": payload }
// envelope convention.
type KafkaPublisher struct {
	writer *kafka.Writer
}

func NewKafkaPublisher(brokers []string) *KafkaPublisher {
	return &KafkaPublisher{
		writer: &kafka.Writer{
			Addr:     kafka.TCP(brokers...),
			Balancer: &kafka.LeastBytes{},
		},
	}
}

func (p *KafkaPublisher) Publish(ctx context.Context, topic, key string, payload []byte, headers map[string]string) error {
	envelope, err := json.Marshal(struct {
		Value json.RawMessage `json:"value"`
	}{Value: json.RawMessage(payload)})
	if err != nil {
		return fmt.Errorf("outbox: marshal kafka envelope: %w", err)
	}

	kafkaHeaders := make([]kafka.Header, 0, len(headers))
	for k, v := range headers {
		kafkaHeaders = append(kafkaHeaders, kafka.Header{Key: k, Value: []byte(v)})
	}

	msg := kafka.Message{
		Topic:   topic,
		Value:   envelope,
		Headers: kafkaHeaders,
	}
	if key != "" {
		msg.Key = []byte(key)
	}

	if err := p.writer.WriteMessages(ctx, msg); err != nil {
		return fmt.Errorf("outbox: kafka write: %w", err)
	}
	return nil
}

func (p *KafkaPublisher) Close() error {
	if p.writer != nil {
		return p.writer.Close()
	}
	return nil
}

// RelayOptions configures a polling outbox relay.
type RelayOptions struct {
	ServiceName        string
	Store              Store
	Publisher          Publisher
	Logger             *observability.Logger
	WorkerID           string
	Interval           time.Duration
	BatchSize          int
	Lease              time.Duration
	RetryDelay         time.Duration
	MaxBatchesPerSweep int
}

// Relay polls the outbox and publishes due rows with lease-based coordination.
type Relay struct {
	serviceName        string
	store              Store
	publisher          Publisher
	logger             *observability.Logger
	workerID           string
	interval           time.Duration
	batchSize          int
	lease              time.Duration
	retryDelay         time.Duration
	maxBatchesPerSweep int

	triggerCh chan struct{}
	sweepMu   sync.Mutex

	mu      sync.Mutex
	started bool
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

func NewRelay(opts RelayOptions) *Relay {
	workerID := opts.WorkerID
	if workerID == "" {
		hostname, _ := os.Hostname()
		if hostname == "" {
			hostname = "notification-service"
		}
		workerID = fmt.Sprintf("%s:%d:%s", hostname, os.Getpid(), uuid.NewString()[:8])
	}
	r := &Relay{
		serviceName:        opts.ServiceName,
		store:              opts.Store,
		publisher:          opts.Publisher,
		logger:             opts.Logger,
		workerID:           workerID,
		interval:           opts.Interval,
		batchSize:          opts.BatchSize,
		lease:              opts.Lease,
		retryDelay:         opts.RetryDelay,
		maxBatchesPerSweep: opts.MaxBatchesPerSweep,
		triggerCh:          make(chan struct{}, 1),
	}
	if r.interval <= 0 {
		r.interval = DefaultInterval
	}
	if r.batchSize <= 0 {
		r.batchSize = DefaultBatchSize
	}
	if r.lease <= 0 {
		r.lease = DefaultLease
	}
	if r.retryDelay <= 0 {
		r.retryDelay = DefaultRetryDelay
	}
	if r.maxBatchesPerSweep <= 0 {
		r.maxBatchesPerSweep = DefaultMaxBatches
	}
	return r
}

// WorkerID exposes the relay identity used for lease ownership.
func (r *Relay) WorkerID() string { return r.workerID }

// Start launches the background polling loop. Safe to call once.
func (r *Relay) Start(ctx context.Context) {
	r.mu.Lock()
	if r.started {
		r.mu.Unlock()
		return
	}
	runCtx, cancel := context.WithCancel(ctx)
	r.started = true
	r.cancel = cancel
	r.mu.Unlock()

	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		ticker := time.NewTicker(r.interval)
		defer ticker.Stop()

		r.safeSweep(runCtx)
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				r.safeSweep(runCtx)
			case <-r.triggerCh:
				r.safeSweep(runCtx)
			}
		}
	}()
}

// Stop cancels polling and waits for the in-flight sweep to settle.
func (r *Relay) Stop() {
	r.mu.Lock()
	cancel := r.cancel
	r.started = false
	r.cancel = nil
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	r.wg.Wait()
}

// Trigger nudges an immediate sweep without blocking.
func (r *Relay) Trigger() {
	select {
	case r.triggerCh <- struct{}{}:
	default:
	}
}

func (r *Relay) safeSweep(ctx context.Context) {
	if _, err := r.SweepOnce(ctx); err != nil && ctx.Err() == nil && r.logger != nil {
		r.logger.Warn(ctx, "Outbox sweep failed", map[string]interface{}{
			"service": r.serviceName,
			"error":   err.Error(),
		})
	}
}

// SweepOnce claims and publishes due rows until the backlog is drained or the
// batch budget is exhausted. Concurrent calls coalesce (non-blocking).
func (r *Relay) SweepOnce(ctx context.Context) (int, error) {
	if !r.sweepMu.TryLock() {
		return 0, nil
	}
	defer r.sweepMu.Unlock()

	published := 0
	for batch := 0; batch < r.maxBatchesPerSweep; batch++ {
		records, err := r.store.ClaimBatch(ctx, r.batchSize, r.workerID, r.lease)
		if err != nil {
			return published, err
		}
		if len(records) == 0 {
			break
		}
		for _, rec := range records {
			if r.publishRecord(ctx, rec) {
				published++
			}
		}
	}

	if pending, err := r.store.CountPending(ctx); err == nil {
		OutboxPendingBacklog.WithLabelValues(r.serviceName).Set(float64(pending))
	}
	return published, nil
}

func (r *Relay) publishRecord(ctx context.Context, rec Record) bool {
	headers := make(map[string]string, len(rec.Headers)+3)
	for k, v := range rec.Headers {
		headers[k] = v
	}
	if headers["x-event-id"] == "" {
		headers["x-event-id"] = rec.ID
	}
	headers["x-outbox-service"] = r.serviceName
	headers["x-outbox-mechanism"] = "polling"

	if err := r.publisher.Publish(ctx, rec.Topic, rec.PartitionKey, rec.Payload, headers); err != nil {
		OutboxEventsFailedTotal.WithLabelValues(r.serviceName).Inc()
		if r.logger != nil {
			r.logger.Warn(ctx, "Outbox publish failed; scheduling retry", map[string]interface{}{
				"service":     r.serviceName,
				"id":          rec.ID,
				"topic":       rec.Topic,
				"attempts":    rec.Attempts,
				"maxAttempts": rec.MaxAttempts,
				"error":       err.Error(),
			})
		}
		_ = r.store.MarkFailed(ctx, rec.ID, r.workerID, err.Error(), r.retryDelay)
		return false
	}

	marked, err := r.store.MarkPublished(ctx, rec.ID, r.workerID)
	if err != nil {
		if r.logger != nil {
			r.logger.Error(ctx, "Outbox event published but markPublished failed", err, map[string]interface{}{
				"service": r.serviceName,
				"id":      rec.ID,
				"topic":   rec.Topic,
			})
		}
		return false
	}
	if !marked && r.logger != nil {
		r.logger.Warn(ctx, "Outbox event published but lease claim was superseded", map[string]interface{}{
			"service": r.serviceName,
			"id":      rec.ID,
			"topic":   rec.Topic,
		})
	}
	return true
}
