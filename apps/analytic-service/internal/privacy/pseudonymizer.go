// Package privacy provides deterministic pseudonymization and PII stripping for
// analytics events before they are persisted to ClickHouse or PostgreSQL.
package privacy

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
)

const (
	// PseudonymPrefix marks values that have already been pseudonymized.
	PseudonymPrefix  = "psn_"
	defaultDevKey    = "dev-analytics-pseudonym-secret-larekmart"
	maxSanitizeDepth = 6
)

// Pseudonymizer replaces direct identifiers with keyed HMAC-SHA256 tokens so
// analytics rows stay linkable for aggregation but cannot be reversed without
// the secret key.
type Pseudonymizer struct {
	key []byte
}

// NewPseudonymizer builds a pseudonymizer from the provided secret key.
func NewPseudonymizer(secret string) *Pseudonymizer {
	if strings.TrimSpace(secret) == "" {
		secret = defaultDevKey
	}
	return &Pseudonymizer{key: []byte(secret)}
}

var (
	defaultOnce   sync.Once
	defaultPseudo *Pseudonymizer
)

// DefaultPseudonymizer lazily builds a process-wide pseudonymizer from
// ANALYTICS_PSEUDONYM_SECRET (falling back to the dev key for tests/local runs).
func DefaultPseudonymizer() *Pseudonymizer {
	defaultOnce.Do(func() {
		defaultPseudo = NewPseudonymizer(os.Getenv("ANALYTICS_PSEUDONYM_SECRET"))
	})
	return defaultPseudo
}

// Pseudonymize returns the deterministic keyed token for an identifier.
// Blank input yields "", and already-pseudonymized values pass through unchanged
// so double sanitization is idempotent.
func (p *Pseudonymizer) Pseudonymize(identifier string) string {
	trimmed := strings.TrimSpace(identifier)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, PseudonymPrefix) {
		return trimmed
	}
	mac := hmac.New(sha256.New, p.key)
	_, _ = mac.Write([]byte(trimmed))
	return PseudonymPrefix + hex.EncodeToString(mac.Sum(nil))
}

// identifierKeys are payload keys whose values identify a data subject and are
// therefore replaced with deterministic pseudonyms (normalized: lowercase,
// underscore/hyphen stripped).
var identifierKeys = map[string]struct{}{
	"userid":     {},
	"authuserid": {},
	"customerid": {},
	"vendorid":   {},
	"sellerid":   {},
	"visitorid":  {},
	"sessionid":  {},
	"clerkid":    {},
	"ownerid":    {},
}

// piiKeys are payload keys dropped entirely before analytics persistence.
// Bare "name" is intentionally absent so product/category names survive.
var piiKeys = map[string]struct{}{
	"email":            {},
	"emailaddress":     {},
	"phone":            {},
	"phonenumber":      {},
	"mobile":           {},
	"mobilenumber":     {},
	"address":          {},
	"addressline1":     {},
	"addressline2":     {},
	"street":           {},
	"streetaddress":    {},
	"shippingaddress":  {},
	"billingaddress":   {},
	"postalcode":       {},
	"zipcode":          {},
	"zip":              {},
	"firstname":        {},
	"lastname":         {},
	"fullname":         {},
	"middlename":       {},
	"givenname":        {},
	"familyname":       {},
	"surname":          {},
	"recipientname":    {},
	"customername":     {},
	"sendername":       {},
	"authorname":       {},
	"reviewername":     {},
	"contactname":      {},
	"dateofbirth":      {},
	"dob":              {},
	"passport":         {},
	"passportnumber":   {},
	"nationalid":       {},
	"ssn":              {},
	"taxid":            {},
	"ipaddress":        {},
	"ip":               {},
	"cardnumber":       {},
	"creditcard":       {},
	"creditcardnumber": {},
	"cvv":              {},
	"cvc":              {},
	"password":         {},
	"secret":           {},
	"token":            {},
	"authorization":    {},
	"iban":             {},
	"bankaccount":      {},
	"accountnumber":    {},
}

func normalizeKey(key string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(key) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// SanitizePayload returns a deep copy of payload with PII keys removed and
// identifier values replaced by deterministic pseudonyms.
func (p *Pseudonymizer) SanitizePayload(payload map[string]interface{}) map[string]interface{} {
	if payload == nil {
		return map[string]interface{}{}
	}
	sanitized, ok := p.sanitizeValue(payload, 0).(map[string]interface{})
	if !ok {
		return map[string]interface{}{}
	}
	return sanitized
}

func (p *Pseudonymizer) sanitizeValue(value interface{}, depth int) interface{} {
	if depth > maxSanitizeDepth {
		return "[TRUNCATED]"
	}
	switch v := value.(type) {
	case map[string]interface{}:
		out := make(map[string]interface{}, len(v))
		for k, val := range v {
			norm := normalizeKey(k)
			if _, drop := piiKeys[norm]; drop {
				continue
			}
			if _, pseudo := identifierKeys[norm]; pseudo {
				if s, ok := stringifyIdentifier(val); ok {
					out[k] = p.Pseudonymize(s)
				}
				continue
			}
			out[k] = p.sanitizeValue(val, depth+1)
		}
		return out
	case []interface{}:
		out := make([]interface{}, len(v))
		for i, item := range v {
			out[i] = p.sanitizeValue(item, depth+1)
		}
		return out
	default:
		return value
	}
}

func stringifyIdentifier(value interface{}) (string, bool) {
	switch v := value.(type) {
	case string:
		trimmed := strings.TrimSpace(v)
		return trimmed, trimmed != ""
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64), true
	case json.Number:
		return v.String(), true
	case int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64:
		return fmt.Sprintf("%v", v), true
	default:
		return "", false
	}
}

var deletionIdentifierKeys = []string{
	"authUserId",
	"auth_user_id",
	"userId",
	"user_id",
	"customerId",
	"customer_id",
	"vendorId",
	"vendor_id",
	"sellerId",
	"seller_id",
	"email",
}

// ExtractDeletionIdentifiers collects every direct identifier present in a
// user deletion event (top level and nested data object), trimmed and deduped.
func ExtractDeletionIdentifiers(payload map[string]interface{}) []string {
	if payload == nil {
		return []string{}
	}
	sources := []map[string]interface{}{payload}
	if data, ok := payload["data"].(map[string]interface{}); ok {
		sources = append(sources, data)
	}

	seen := make(map[string]struct{})
	identifiers := make([]string, 0, 4)
	for _, src := range sources {
		for _, key := range deletionIdentifierKeys {
			raw, exists := src[key]
			if !exists || raw == nil {
				continue
			}
			val, ok := stringifyIdentifier(raw)
			if !ok || val == "" {
				continue
			}
			if _, dup := seen[val]; dup {
				continue
			}
			seen[val] = struct{}{}
			identifiers = append(identifiers, val)
		}
	}
	return identifiers
}
