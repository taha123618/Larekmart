package outbox

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

// Metric names intentionally match packages/kafka/src/outbox.ts so the shared
// PollingOutboxPublishFailureSpike and PollingOutboxBacklogHigh alert rules
// cover Go services without per-language rule forks.
var (
	OutboxEventsFailedTotal = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "outbox_events_failed_total",
		Help: "Total number of failed polling-outbox publish attempts",
	}, []string{"service"})

	OutboxPendingBacklog = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "outbox_pending_backlog",
		Help: "Number of PENDING or PROCESSING events in the polling outbox",
	}, []string{"service"})
)
