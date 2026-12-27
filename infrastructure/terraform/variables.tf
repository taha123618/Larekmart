variable "aws_region" {
  description = "Target AWS Region"
  type        = string
  default     = "us-east-1"
}

variable "environment" {
  description = "Deployment environment name (dev, staging, prod)"
  type        = string
}

variable "vpc_cidr" {
  description = "CIDR block for the VPC"
  type        = string
  default     = "10.0.0.0/16"
}

variable "availability_zones" {
  description = "List of availability zones"
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b", "us-east-1c"]
}

variable "cluster_name" {
  description = "EKS Cluster Name"
  type        = string
  default     = "larekmart-eks"
}

variable "cluster_version" {
  description = "Kubernetes control plane version"
  type        = string
  default     = "1.30"
}

variable "node_group_desired_size" {
  description = "Desired number of worker nodes"
  type        = number
  default     = 3
}

variable "node_group_min_size" {
  description = "Minimum number of worker nodes"
  type        = number
  default     = 2
}

variable "node_group_max_size" {
  description = "Maximum number of worker nodes"
  type        = number
  default     = 10
}

variable "node_instance_types" {
  description = "Instance types for EKS managed node group"
  type        = list(string)
  default     = ["t3.xlarge"]
}

variable "enable_single_nat_gateway" {
  description = "Use a single NAT Gateway to reduce costs in non-production environments"
  type        = bool
  default     = false
}

variable "db_instance_class" {
  description = "PostgreSQL RDS instance type"
  type        = string
  default     = "db.t4g.medium"
}

variable "db_allocated_storage" {
  description = "Allocated storage in GB for PostgreSQL RDS"
  type        = number
  default     = 50
}

variable "db_create_read_replica" {
  description = "Create a same-region RDS read replica for the read path (POSTGRES_READ_REPLICA_HOST)"
  type        = bool
  default     = false
}

variable "redis_node_type" {
  description = "ElastiCache Redis node type"
  type        = string
  default     = "cache.t4g.medium"
}

variable "argocd_helm_version" {
  description = "Argo CD Helm Chart Version"
  type        = string
  default     = "7.3.11"
}

variable "enable_karpenter" {
  description = "Install the Karpenter controller, IRSA roles, and node instance profile"
  type        = bool
  default     = true
}

variable "karpenter_version" {
  description = "Karpenter Helm OCI chart version"
  type        = string
  default     = "1.1.0"
}

variable "karpenter_interruption_queue_name" {
  description = "SQS queue name consumed by Karpenter for spot/on-demand interruption handling"
  type        = string
  default     = "larekmart-karpenter-interruption"
}

variable "enable_cloudfront_waf" {
  description = "Create a CLOUDFRONT-scoped WAF v2 Web ACL for the edge CDN (must be managed in us-east-1)"
  type        = bool
  default     = false
}

variable "enable_cdn" {
  description = "Create the CloudFront edge distribution"
  type        = bool
  default     = false
}

variable "cdn_origin_domain_name" {
  description = "Origin hostname (ingress or gateway) CloudFront forwards to"
  type        = string
  default     = ""
}

variable "cdn_certificate_arn" {
  description = "Optional ACM certificate ARN in us-east-1 for CloudFront custom aliases"
  type        = string
  default     = null
}

variable "cdn_aliases" {
  description = "Custom domain aliases served by CloudFront"
  type        = list(string)
  default     = []
}

variable "enable_dns" {
  description = "Create Route 53 failover records for the regional gateways"
  type        = bool
  default     = false
}

variable "dns_domain_name" {
  description = "Apex domain for the Route 53 hosted zone"
  type        = string
  default     = "larekmart.com"
}

variable "dns_create_zone" {
  description = "Create the Route 53 hosted zone (set false to use dns_zone_id)"
  type        = bool
  default     = false
}

variable "dns_zone_id" {
  description = "Existing Route 53 hosted zone ID when dns_create_zone is false"
  type        = string
  default     = ""
}

variable "dns_record_name" {
  description = "Failover record name (for example api.larekmart.com)"
  type        = string
  default     = "api.larekmart.com"
}

variable "dns_primary_target" {
  description = "Primary region gateway hostname"
  type        = string
  default     = ""
}

variable "dns_secondary_target" {
  description = "Passive/failover region gateway hostname"
  type        = string
  default     = ""
}

variable "dns_enable_dnssec" {
  description = "Enable DNSSEC signing for a hosted zone created by the dns module (requires us-east-1 and a DS record at the registrar)"
  type        = bool
  default     = false
}

variable "enable_media_bucket" {
  description = "Create the encrypted S3 media bucket"
  type        = bool
  default     = false
}

variable "media_bucket_name" {
  description = "Globally unique media bucket name"
  type        = string
  default     = ""
}

variable "media_kms_key_arn" {
  description = "Optional KMS key ARN for SSE-KMS on the media bucket"
  type        = string
  default     = null
}

variable "media_enable_replication" {
  description = "Create a replica bucket and enable cross-region replication for media"
  type        = bool
  default     = false
}

variable "media_replica_region" {
  description = "Replica region for the media bucket"
  type        = string
  default     = "eu-west-1"
}

variable "enable_backup_bucket" {
  description = "Create the immutable database backup S3 bucket with Object Lock"
  type        = bool
  default     = true
}

variable "backup_bucket_name" {
  description = "Globally unique backup bucket name (defaults to <media_bucket_name>-backups)"
  type        = string
  default     = ""
}

variable "backup_object_lock_mode" {
  description = "Default S3 Object Lock retention mode for backups (GOVERNANCE or COMPLIANCE)"
  type        = string
  default     = "GOVERNANCE"
}

variable "backup_object_lock_retention_days" {
  description = "Default S3 Object Lock retention period in days for backup objects"
  type        = number
  default     = 30
}

variable "enable_cloudwatch_exporter_irsa" {
  description = "Create the IRSA role assumed by the observability cloudwatch-exporter ServiceAccount for AWS WAF metric export"
  type        = bool
  default     = true
}

variable "enable_security_findings_routing" {
  description = "Create EventBridge rules and SNS topic that route GuardDuty and Security Hub findings to incident responders"
  type        = bool
  default     = true
}

variable "security_findings_min_severity" {
  description = "Minimum GuardDuty severity (0.1-10) and Security Hub normalized severity (0-100) routed by EventBridge"
  type        = number
  default     = 4
}

variable "security_findings_alert_email" {
  description = "Optional email address subscribed to the security findings SNS topic"
  type        = string
  default     = ""
}

variable "security_findings_pagerduty_routing_key" {
  description = "Optional PagerDuty Events API v2 routing key for direct GuardDuty/Security Hub dispatch"
  type        = string
  default     = ""
  sensitive   = true
}

variable "security_findings_slack_webhook_url" {
  description = "Optional Slack incoming webhook URL for direct GuardDuty/Security Hub posting"
  type        = string
  default     = ""
  sensitive   = true
}
