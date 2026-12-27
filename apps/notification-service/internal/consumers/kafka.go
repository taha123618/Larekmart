package consumers

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/taha123618/Larekmart/apps/notification-service/internal/observability"
	"github.com/segmentio/kafka-go"
)

// ConsumerManager coordinates background Kafka readers for configured topics.
type ConsumerManager struct {
	brokers []string
	groupID string
	topics  []string
	handler   *DomainEventHandler
	logger    *observability.Logger
	readers   []*kafka.Reader
	dlqWriter *kafka.Writer
	wg        sync.WaitGroup
	cancel    context.CancelFunc
}

func NewConsumerManager(
	brokers []string,
	groupID string,
	topics []string,
	handler *DomainEventHandler,
	logger *observability.Logger,
) *ConsumerManager {
	return &ConsumerManager{
		brokers: brokers,
		groupID: groupID,
		topics:  topics,
		handler: handler,
		logger:  logger,
		dlqWriter: &kafka.Writer{
			Addr:         kafka.TCP(brokers...),
			Balancer:     &kafka.LeastBytes{},
			RequiredAcks: kafka.RequireAll,
		},
	}
}

// Start launches a background goroutine reader for each subscribed topic.
func (m *ConsumerManager) Start(ctx context.Context) {
	consumerCtx, cancel := context.WithCancel(ctx)
	m.cancel = cancel

	for _, topic := range m.topics {
		reader := kafka.NewReader(kafka.ReaderConfig{
			Brokers:        m.brokers,
			GroupID:        m.groupID,
			Topic:          topic,
			MinBytes:       10e3, // 10KB
			MaxBytes:       10e6, // 10MB
			CommitInterval: time.Second,
			StartOffset:    kafka.FirstOffset, // tolerant of new consumer group replays
		})
		m.readers = append(m.readers, reader)

		m.wg.Add(1)
		go m.consumeLoop(consumerCtx, reader, topic)
	}

	m.logger.Info(ctx, fmt.Sprintf("Kafka Consumer Manager started for %d topic(s)", len(m.topics)), map[string]interface{}{
		"topics":   m.topics,
		"group_id": m.groupID,
	})
}

func (m *ConsumerManager) consumeLoop(ctx context.Context, reader *kafka.Reader, topic string) {
	defer m.wg.Done()

	for {
		select {
		case <-ctx.Done():
			return
		default:
			msg, err := reader.FetchMessage(ctx)
			if err != nil {
				if ctx.Err() != nil {
					return
				}
				m.logger.Warn(ctx, fmt.Sprintf("Kafka read warning on topic '%s'", topic), map[string]interface{}{
					"error": err.Error(),
				})
				time.Sleep(500 * time.Millisecond)
				continue
			}

			// Process event with bounded retries before DLQ routing
			const maxAttempts = 3
			var processErr error
			for attempt := 1; attempt <= maxAttempts; attempt++ {
				processErr = m.handler.HandleEvent(ctx, topic, msg.Key, msg.Value)
				if processErr == nil {
					break
				}
				if attempt < maxAttempts {
					backoff := time.Duration(attempt) * 250 * time.Millisecond
					m.logger.Warn(ctx, fmt.Sprintf("Retryable error on topic '%s' (attempt %d/%d)", topic, attempt, maxAttempts), map[string]interface{}{
						"offset":    msg.Offset,
						"partition": msg.Partition,
						"error":     processErr.Error(),
					})
					select {
					case <-ctx.Done():
						return
					case <-time.After(backoff):
					}
				}
			}

			if processErr != nil {
				m.logger.Error(ctx, fmt.Sprintf("Terminal error processing message from topic '%s'; dispatching to DLQ", topic), processErr, map[string]interface{}{
					"offset":    msg.Offset,
					"partition": msg.Partition,
				})
				if m.dlqWriter == nil {
					// Fail closed: do not commit offset if no DLQ writer is available
					time.Sleep(500 * time.Millisecond)
					continue
				}
				dlqErr := m.dlqWriter.WriteMessages(ctx, kafka.Message{
					Topic: topic + ".dlq",
					Key:   msg.Key,
					Value: msg.Value,
					Headers: []kafka.Header{
						{Key: "x-original-topic", Value: []byte(topic)},
						{Key: "x-original-partition", Value: []byte(fmt.Sprintf("%d", msg.Partition))},
						{Key: "x-original-offset", Value: []byte(fmt.Sprintf("%d", msg.Offset))},
						{Key: "x-consumer-group", Value: []byte(m.groupID)},
						{Key: "x-error-message", Value: []byte(processErr.Error())},
					},
				})
				if dlqErr != nil {
					m.logger.Error(ctx, fmt.Sprintf("DLQ publish failed for topic '%s'; refusing to commit offset", topic), dlqErr, map[string]interface{}{
						"offset":    msg.Offset,
						"partition": msg.Partition,
					})
					time.Sleep(time.Second)
					continue
				}
			}

			// Commit offset only after processing succeeded or message was durably written to DLQ
			if commitErr := reader.CommitMessages(ctx, msg); commitErr != nil {
				m.logger.Warn(ctx, fmt.Sprintf("Failed to commit offset on topic '%s'", topic), map[string]interface{}{
					"offset": msg.Offset,
					"error":  commitErr.Error(),
				})
			}
		}
	}
}

// Close gracefully stops all readers and waits for loops to exit.
func (m *ConsumerManager) Close() error {
	if m.cancel != nil {
		m.cancel()
	}

	for _, reader := range m.readers {
		_ = reader.Close()
	}

	m.wg.Wait()
	if m.dlqWriter != nil {
		_ = m.dlqWriter.Close()
	}
	m.logger.Info(context.Background(), "Kafka Consumer Manager stopped cleanly")
	return nil
}
