package config

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// Config encapsulates runtime configuration parameters for analytic-service.
type Config struct {
	Port                     string
	DatabaseURL              string
	ClickHouseURL            string
	ClickHouseEnabled        bool
	RedisURL                 string
	RedisKeyPrefix           string
	ChartCacheTTL            time.Duration
	EventsCacheTTL           time.Duration
	KafkaBrokers             []string
	KafkaGroupID             string
	KafkaNumPartitions       int
	ClientURL                string
	AdminURL                 string
	InternalServiceSecret    string
	ClerkSecretKey           string
	AppEnv                   string
	AnalyticsPseudonymSecret string
	BatchSize                int
	FlushInterval            time.Duration
	QueueCapacity            int
	WorkerCount              int
}

// Load reads and parses configuration from environment variables with sensible defaults.
func Load() *Config {
	port := getEnv("PORT", "8004")
	dbURL := getEnv("DATABASE_URL", "postgresql://postgres:password123@localhost:5433/analytics_db?sslmode=disable")
	clickhouseURL := getEnv("CLICKHOUSE_URL", "http://default:clickhouse123@localhost:8123/analytics_db")
	clickhouseEnabled := getEnvAsBool("CLICKHOUSE_ENABLED", true)
	redisURL := getEnv("REDIS_URL", "redis://localhost:6379")
	redisPrefix := getEnv("REDIS_KEY_PREFIX", "analytics:v1:")

	chartTTLSec := getEnvAsInt("ANALYTICS_CHART_CACHE_TTL_SECONDS", 60)
	eventsTTLSec := getEnvAsInt("ANALYTICS_EVENTS_CACHE_TTL_SECONDS", 15)

	kafkaBrokersStr := getEnv("KAFKA_BROKERS", "localhost:9094,localhost:9095,localhost:9096")
	kafkaBrokers := splitAndTrim(kafkaBrokersStr, ",")
	kafkaGroupID := getEnv("KAFKA_GROUP_ID", "analytic-service-group")

	batchSize := getEnvAsInt("ANALYTICS_BATCH_SIZE", 10000)
	flushIntervalMs := getEnvAsInt("ANALYTICS_FLUSH_INTERVAL_MS", 500)
	queueCapacity := getEnvAsInt("ANALYTICS_QUEUE_CAPACITY", 50000)
	kafkaNumPartitions := getEnvAsInt("KAFKA_NUM_PARTITIONS", 3)
	workerCount := getEnvAsInt("ANALYTICS_WORKER_COUNT", 3)

	// Keep consumer worker counts strictly aligned with partition counts to prevent consumer thread starvation
	if workerCount > kafkaNumPartitions && kafkaNumPartitions > 0 {
		workerCount = kafkaNumPartitions
	}

	appEnv := getEnv("APP_ENV", getEnv("NODE_ENV", "development"))
	internalSecret := getEnv("INTERNAL_SERVICE_SECRET", "dev-shared-internal-secret-larekmart")
	ValidateInternalServiceSecret(internalSecret, appEnv, "analytic-service")

	// Keyed HMAC pseudonymization secret. Explicit values must be high-entropy in
	// production; when unset we derive a stable key from the internal secret so
	// existing deployments keep working without a new mandatory env var.
	pseudonymSecret := strings.TrimSpace(getEnv("ANALYTICS_PSEUDONYM_SECRET", ""))
	if pseudonymSecret == "" {
		pseudonymSecret = deriveAnalyticsPseudonymSecret(internalSecret)
	} else {
		ValidateAnalyticsPseudonymSecret(pseudonymSecret, appEnv, "analytic-service")
	}

	return &Config{
		Port:                     port,
		DatabaseURL:              dbURL,
		ClickHouseURL:            clickhouseURL,
		ClickHouseEnabled:        clickhouseEnabled,
		RedisURL:                 redisURL,
		RedisKeyPrefix:           redisPrefix,
		ChartCacheTTL:            time.Duration(chartTTLSec) * time.Second,
		EventsCacheTTL:           time.Duration(eventsTTLSec) * time.Second,
		KafkaBrokers:             kafkaBrokers,
		KafkaGroupID:             kafkaGroupID,
		KafkaNumPartitions:       kafkaNumPartitions,
		ClientURL:                getEnv("CLIENT_URL", "http://localhost:3002"),
		AdminURL:                 getEnv("ADMIN_URL", "http://localhost:3003"),
		InternalServiceSecret:    internalSecret,
		ClerkSecretKey:           getEnv("CLERK_SECRET_KEY", ""),
		AppEnv:                   appEnv,
		AnalyticsPseudonymSecret: pseudonymSecret,
		BatchSize:                batchSize,
		FlushInterval:            time.Duration(flushIntervalMs) * time.Millisecond,
		QueueCapacity:            queueCapacity,
		WorkerCount:              workerCount,
	}
}

func deriveAnalyticsPseudonymSecret(internalSecret string) string {
	sum := sha256.Sum256([]byte("larekmart:analytics-pseudonym:" + internalSecret))
	return hex.EncodeToString(sum[:])
}

// ValidateAnalyticsPseudonymSecret refuses weak or placeholder values in production.
func ValidateAnalyticsPseudonymSecret(secret, envName, serviceName string) {
	if envName != "production" {
		return
	}
	trimmed := strings.TrimSpace(secret)
	lower := strings.ToLower(trimmed)
	if len(trimmed) < 16 ||
		lower == "dev-analytics-pseudonym-secret-larekmart" ||
		strings.Contains(lower, "placeholder") ||
		strings.Contains(lower, "change-me") ||
		strings.Contains(lower, "example") ||
		strings.Contains(lower, "dummy") {
		panic(fmt.Sprintf(
			"[%s] FATAL: Production deployment requires a secure, high-entropy ANALYTICS_PSEUDONYM_SECRET (min 16 chars). Refusing to boot with placeholder.",
			serviceName,
		))
	}
}

func ValidateInternalServiceSecret(secret, envName, serviceName string) {
	if envName != "production" {
		return
	}
	trimmed := strings.TrimSpace(secret)
	lower := strings.ToLower(trimmed)
	if len(trimmed) < 16 ||
		lower == "dev-shared-internal-secret-larekmart" ||
		strings.Contains(lower, "placeholder") ||
		strings.Contains(lower, "change-me") ||
		strings.Contains(lower, "example") ||
		strings.Contains(lower, "dummy") {
		panic(fmt.Sprintf(
			"[%s] FATAL: Production deployment requires a secure, high-entropy INTERNAL_SERVICE_SECRET (min 16 chars). Refusing to boot with placeholder.",
			serviceName,
		))
	}
}

func getEnv(key, defaultVal string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return defaultVal
}

func getEnvAsInt(key string, defaultVal int) int {
	valStr := os.Getenv(key)
	if valStr == "" {
		return defaultVal
	}
	val, err := strconv.Atoi(valStr)
	if err != nil {
		return defaultVal
	}
	return val
}

func getEnvAsBool(key string, defaultVal bool) bool {
	valStr := os.Getenv(key)
	if valStr == "" {
		return defaultVal
	}
	val, err := strconv.ParseBool(valStr)
	if err != nil {
		return defaultVal
	}
	return val
}

func splitAndTrim(s, sep string) []string {
	parts := strings.Split(s, sep)
	var out []string
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
