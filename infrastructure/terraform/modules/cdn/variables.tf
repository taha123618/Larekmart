variable "environment" {
  description = "Deployment environment name"
  type        = string
}

variable "origin_domain_name" {
  description = "Origin hostname (for example the ingress or gateway CNAME) CloudFront forwards to"
  type        = string
}

variable "origin_protocol_policy" {
  description = "Protocol CloudFront uses to talk to the origin (http-only, https-only, or match-viewer)"
  type        = string
  default     = "https-only"
}

variable "web_acl_arn" {
  description = "Optional CLOUDFRONT-scoped WAF v2 Web ACL ARN"
  type        = string
  default     = null
}

variable "certificate_arn" {
  description = "Optional ACM certificate ARN in us-east-1 for custom aliases"
  type        = string
  default     = null
}

variable "aliases" {
  description = "Custom domain aliases served by the distribution"
  type        = list(string)
  default     = []
}

variable "price_class" {
  description = "CloudFront price class"
  type        = string
  default     = "PriceClass_200"
}
