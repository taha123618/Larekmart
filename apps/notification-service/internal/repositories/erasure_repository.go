package repositories

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"
)

// UserErasureResult reports how many notification records were anonymized or removed.
type UserErasureResult struct {
	NotificationsAnonymized int64
	DeliveriesAnonymized    int64
	DevicesRemoved          int64
	PreferencesRemoved      int64
	EventsRedacted          int64
}

// ErasureRepository applies GDPR Art. 17 user-data erasure across notification tables.
type ErasureRepository struct {
	db *pgxpool.Pool
}

func NewErasureRepository(db *pgxpool.Pool) *ErasureRepository {
	return &ErasureRepository{db: db}
}

// AnonymizeUserData removes or redacts all notification data linked to the given
// user identifiers in a single transaction. Message bodies/metadata and delivery
// recipients are redacted rather than deleted so delivery audit counts survive.
func (r *ErasureRepository) AnonymizeUserData(ctx context.Context, userIDs []string) (*UserErasureResult, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("erasure repository not configured")
	}
	result := &UserErasureResult{}
	if len(userIDs) == 0 {
		return result, nil
	}

	tx, err := r.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to begin erasure transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	// 1. Redact delivery recipients for notifications owned by the user.
	tag, err := tx.Exec(ctx, `
		UPDATE notification_deliveries d
		SET recipient = 'redacted', last_error = NULL, updated_at = NOW()
		FROM notifications n
		WHERE d.notification_id = n.id AND n.user_id = ANY($1)
	`, userIDs)
	if err != nil {
		return nil, fmt.Errorf("failed to redact notification deliveries: %w", err)
	}
	result.DeliveriesAnonymized = tag.RowsAffected()

	// 2. Anonymize notification rows while retaining the audit shell.
	tag, err = tx.Exec(ctx, `
		UPDATE notifications
		SET user_id = 'deleted-user',
			title = 'Notification erased',
			body = 'This notification was erased in response to a user deletion request.',
			metadata = '{}'::jsonb,
			updated_at = NOW()
		WHERE user_id = ANY($1)
	`, userIDs)
	if err != nil {
		return nil, fmt.Errorf("failed to anonymize notifications: %w", err)
	}
	result.NotificationsAnonymized = tag.RowsAffected()

	// 3. Remove device push tokens so no further messages can be delivered.
	tag, err = tx.Exec(ctx, `DELETE FROM user_devices WHERE user_id = ANY($1)`, userIDs)
	if err != nil {
		return nil, fmt.Errorf("failed to delete user devices: %w", err)
	}
	result.DevicesRemoved = tag.RowsAffected()

	// 4. Remove notification preferences.
	tag, err = tx.Exec(ctx, `DELETE FROM notification_preferences WHERE user_id = ANY($1)`, userIDs)
	if err != nil {
		return nil, fmt.Errorf("failed to delete notification preferences: %w", err)
	}
	result.PreferencesRemoved = tag.RowsAffected()

	// 5. Redact raw event payloads that referenced the user (audit/idempotency shells kept).
	tag, err = tx.Exec(ctx, `
		UPDATE notification_events
		SET payload = '{}'::jsonb
		WHERE payload->>'userId' = ANY($1)
		   OR payload->>'authUserId' = ANY($1)
		   OR payload->>'email' = ANY($1)
		   OR payload->'data'->>'userId' = ANY($1)
		   OR payload->'data'->>'authUserId' = ANY($1)
		   OR payload->'data'->>'email' = ANY($1)
	`, userIDs)
	if err != nil {
		return nil, fmt.Errorf("failed to redact notification events: %w", err)
	}
	result.EventsRedacted = tag.RowsAffected()

	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("failed to commit erasure transaction: %w", err)
	}

	return result, nil
}
