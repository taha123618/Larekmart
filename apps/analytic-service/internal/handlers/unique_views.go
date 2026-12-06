package handlers

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/taha123618/Larekmart/apps/analytic-service/internal/cache"
)

// TrackUniqueViewRequest is the payload for recording a unique view in HyperLogLog.
type TrackUniqueViewRequest struct {
	EntityType string `json:"entityType"`
	EntityID   string `json:"entityId"`
	VisitorID  string `json:"visitorId"`
	Day        string `json:"day,omitempty"`
}

// NewUniqueViewsHandler handles HyperLogLog unique viewer tracking and queries.
func NewUniqueViewsHandler(redisClient *cache.RedisClient) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")

		if r.Method == http.MethodPost {
			var req TrackUniqueViewRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{"message": "Invalid JSON payload"})
				return
			}
			if req.EntityType == "" || req.EntityID == "" || req.VisitorID == "" {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{"message": "entityType, entityId, and visitorId are required"})
				return
			}
			day := req.Day
			if day == "" {
				day = time.Now().UTC().Format("2006-01-02")
			}
			_ = redisClient.TrackUniqueView(r.Context(), req.EntityType, req.EntityID, req.VisitorID, day)
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"tracked":    true,
				"entityType": req.EntityType,
				"entityId":   req.EntityID,
				"day":        day,
			})
			return
		}

		entityType := r.URL.Query().Get("entityType")
		entityID := r.URL.Query().Get("entityId")
		if entityType == "" || entityID == "" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": "entityType and entityId query parameters are required"})
			return
		}
		daysParam := r.URL.Query().Get("days")
		var days []string
		if daysParam != "" {
			for _, d := range strings.Split(daysParam, ",") {
				if trimmed := strings.TrimSpace(d); trimmed != "" {
					days = append(days, trimmed)
				}
			}
		} else {
			days = []string{time.Now().UTC().Format("2006-01-02")}
		}

		count, err := redisClient.GetUniqueViews(r.Context(), entityType, entityID, days...)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": "Failed to read unique views"})
			return
		}

		_ = json.NewEncoder(w).Encode(map[string]any{
			"entityType":  entityType,
			"entityId":    entityID,
			"days":        days,
			"uniqueViews": count,
			"approximate": true,
		})
	}
}
