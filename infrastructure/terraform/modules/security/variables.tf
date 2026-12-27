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

variable "enable_cloudwatch_exporter_irsa" {
  description = "Create the IRSA role assumed by the observability cloudwatch-exporter ServiceAccount (requires the EKS OIDC provider)"
  type        = bool
  default     = true
}

variable "oidc_provider_arn" {
  description = "ARN of the EKS cluster OIDC provider used for IRSA trust policies"
  type        = string
  default     = ""
}

variable "oidc_provider_url" {
  description = "Issuer URL of the EKS cluster OIDC provider (https://...)"
  type        = string
  default     = ""
}

variable "enable_security_findings_routing" {
  description = "Create EventBridge rules and SNS topic that route GuardDuty and Security Hub findings to responders"
  type        = bool
  default     = true
}

variable "security_findings_min_severity" {
  description = "Minimum GuardDuty severity (0.1-10) and Security Hub normalized severity (0-100) routed to responders"
  type        = number
  default     = 4
}

variable "security_findings_alert_email" {
  description = "Optional email address subscribed to the security findings SNS topic for incident alerts"
  type        = string
  default     = ""
}

variable "security_findings_pagerduty_routing_key" {
  description = "Optional PagerDuty Events API v2 routing key; when set, findings are dispatched directly to PagerDuty"
  type        = string
  default     = ""
  sensitive   = true
}

variable "security_findings_slack_webhook_url" {
  description = "Optional Slack incoming webhook URL; when set, findings are posted directly to Slack"
  type        = string
  default     = ""
  sensitive   = true
}
