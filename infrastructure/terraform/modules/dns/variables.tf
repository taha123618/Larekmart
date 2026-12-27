variable "environment" {
  description = "Deployment environment name"
  type        = string
}

variable "domain_name" {
  description = "Apex domain for the Route 53 hosted zone (for example larekmart.com)"
  type        = string
}

variable "create_zone" {
  description = "Create the hosted zone. Set false to use an existing zone via zone_id"
  type        = bool
  default     = false
}

variable "zone_id" {
  description = "Existing Route 53 hosted zone ID when create_zone is false"
  type        = string
  default     = ""
}

variable "record_name" {
  description = "Failover record name (for example api.larekmart.com)"
  type        = string
}

variable "primary_target" {
  description = "Primary region gateway hostname"
  type        = string
}

variable "secondary_target" {
  description = "Passive/failover region gateway hostname"
  type        = string
}

variable "health_check_path" {
  description = "HTTPS health check path on the primary gateway"
  type        = string
  default     = "/health/ready"
}

variable "enable_dnssec" {
  description = "Enable DNSSEC signing for a hosted zone created by this module (requires a Route 53 DNSSEC KMS key in us-east-1 and a DS record at the registrar)"
  type        = bool
  default     = false
}
