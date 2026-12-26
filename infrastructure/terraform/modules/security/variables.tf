variable "environment" {
  description = "Target deployment environment (development, staging, production)"
  type        = string
}

variable "rate_limit_requests" {
  description = "Maximum requests allowed from a single IP address per 5-minute evaluation window"
  type        = number
  default     = 2000
}

variable "enable_cloudfront_waf" {
  description = "Create a CLOUDFRONT-scoped WAF v2 Web ACL for the edge CDN (must be managed in us-east-1)"
  type        = bool
  default     = false
}

variable "waf_log_retention_days" {
  description = "Retention (days) for WAF v2 request logs delivered to CloudWatch Logs"
  type        = number
  default     = 90
}
