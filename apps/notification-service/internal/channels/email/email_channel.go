package email

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/segmentio/kafka-go"
	"github.com/taha123618/Larekmart/apps/notification-service/internal/models"
	"github.com/taha123618/Larekmart/apps/notification-service/internal/observability"
	"github.com/taha123618/Larekmart/apps/notification-service/internal/outbox"
)

// OutboxEnqueuer persists a dispatch event into the transactional outbox. The
// outbox relay drains it to Kafka asynchronously with lease-based retries.
type OutboxEnqueuer func(ctx context.Context, input outbox.EventInput) (string, error)

// Option customizes EmailChannel construction without breaking existing callers.
type Option func(*EmailChannel)

// WithOutboxEnqueuer routes email dispatch events through the shared outbox
// instead of writing directly to Kafka.
func WithOutboxEnqueuer(enqueuer OutboxEnqueuer) Option {
	return func(c *EmailChannel) {
		c.enqueuer = enqueuer
	}
}

type EmailChannel struct {
	kafkaWriter *kafka.Writer
	enqueuer    OutboxEnqueuer
	logger      *observability.Logger
	topic       string
	enabled     bool
}

func NewEmailChannel(brokers []string, topic string, enabled bool, logger *observability.Logger, opts ...Option) *EmailChannel {
	var writer *kafka.Writer
	if len(brokers) > 0 && brokers[0] != "" {
		writer = &kafka.Writer{
			Addr:     kafka.TCP(brokers...),
			Topic:    topic,
			Balancer: &kafka.LeastBytes{},
		}
	}
	c := &EmailChannel{
		kafkaWriter: writer,
		logger:      logger,
		topic:       topic,
		enabled:     enabled,
	}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

func (c *EmailChannel) Name() models.ChannelType {
	return models.ChannelEmail
}

func (c *EmailChannel) Send(ctx context.Context, delivery *models.NotificationDelivery, n *models.Notification) error {
	if !c.enabled {
		c.logger.Info(ctx, "Email channel is disabled, skipping delivery", map[string]interface{}{
			"recipient": delivery.Recipient,
		})
		return nil
	}

	c.logger.Info(ctx, fmt.Sprintf("Dispatching email notification to %s", delivery.Recipient), map[string]interface{}{
		"notification_id": n.ID,
		"delivery_id":     delivery.ID,
		"subject":         n.Title,
	})

	payload := map[string]interface{}{
		"email":   delivery.Recipient,
		"subject": n.Title,
		"text":    n.Body,
		"html":    n.Metadata["html_body"],
		"context": n.Metadata,
	}

	// Preferred path: durable transactional outbox (drained by the polling relay).
	if c.enqueuer != nil {
		if _, err := c.enqueuer(ctx, outbox.EventInput{
			Topic:        c.topic,
			Payload:      payload,
			PartitionKey: n.UserID,
		}); err != nil {
			return fmt.Errorf("failed to enqueue email dispatch event: %w", err)
		}
		return nil
	}

	// Legacy direct-publish fallback when no outbox is wired (e.g. unit tests).
	if c.kafkaWriter != nil {
		envelope := models.KafkaEnvelope{Value: payload}
		data, err := json.Marshal(envelope)
		if err != nil {
			return fmt.Errorf("failed to marshal email event payload: %w", err)
		}

		err = c.kafkaWriter.WriteMessages(ctx, kafka.Message{
			Key:   []byte(n.UserID),
			Value: data,
		})
		if err != nil {
			return fmt.Errorf("failed to write email message to Kafka: %w", err)
		}
	}

	return nil
}

func (c *EmailChannel) Close() error {
	if c.kafkaWriter != nil {
		return c.kafkaWriter.Close()
	}
	return nil
}
