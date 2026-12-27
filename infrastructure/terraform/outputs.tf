output "vpc_id" {
  description = "The ID of the provisioned VPC"
  value       = module.vpc.vpc_id
}

output "eks_cluster_name" {
  description = "The EKS cluster name"
  value       = module.eks.cluster_name
}

output "eks_cluster_endpoint" {
  description = "Endpoint URL for Kubernetes API server"
  value       = module.eks.cluster_endpoint
}

output "eks_kubeconfig_command" {
  description = "Run this command to configure local kubectl to connect to the cluster"
  value       = "aws eks --region ${var.aws_region} update-kubeconfig --name ${module.eks.cluster_name}"
}

output "postgres_endpoint" {
  description = "PostgreSQL database connection endpoint"
  value       = module.database.postgres_endpoint
}

output "postgres_reader_endpoint" {
  description = "PostgreSQL read replica hostname (falls back to primary when db_create_read_replica is false)"
  value       = module.database.postgres_reader_endpoint
}

output "postgres_admin_username" {
  description = "PostgreSQL admin username (POSTGRES_USER in the production ConfigMap)"
  value       = module.database.postgres_admin_username
}

output "postgres_db_name" {
  description = "Initial PostgreSQL database name"
  value       = module.database.postgres_db_name
}

output "redis_primary_endpoint" {
  description = "ElastiCache Redis primary endpoint address"
  value       = module.database.redis_primary_endpoint
}

output "redis_reader_endpoint" {
  description = "ElastiCache Redis reader endpoint address"
  value       = module.database.redis_reader_endpoint
}

output "argocd_helm_status" {
  description = "Status of Argo CD deployment"
  value       = module.argocd.argocd_helm_status
}

output "waf_acl_arn" {
  description = "ARN of the AWS WAF v2 Web ACL protecting ingress"
  value       = module.security.waf_acl_arn
}

output "karpenter_controller_role_arn" {
  description = "IAM role ARN bound to the Karpenter controller ServiceAccount"
  value       = var.enable_karpenter ? module.karpenter[0].controller_role_arn : null
}

output "karpenter_node_role_name" {
  description = "IAM role name assumed by Karpenter-provisioned EC2 nodes"
  value       = var.enable_karpenter ? module.karpenter[0].node_role_name : null
}

output "karpenter_node_instance_profile_name" {
  description = "Instance profile attached to Karpenter-provisioned EC2 nodes"
  value       = var.enable_karpenter ? module.karpenter[0].node_instance_profile_name : null
}

output "cloudfront_waf_acl_arn" {
  description = "ARN of the CLOUDFRONT-scoped WAF v2 Web ACL when enabled"
  value       = module.security.cloudfront_waf_acl_arn
}

output "cdn_distribution_id" {
  description = "CloudFront distribution ID when the edge CDN is enabled"
  value       = var.enable_cdn ? module.cdn[0].distribution_id : null
}

output "cdn_domain_name" {
  description = "CloudFront distribution domain name when the edge CDN is enabled"
  value       = var.enable_cdn ? module.cdn[0].domain_name : null
}

output "dns_name_servers" {
  description = "Route 53 hosted zone name servers when this stack creates the zone"
  value       = var.enable_dns ? module.dns[0].name_servers : null
}

output "dns_dnssec_ds_record" {
  description = "DS record to publish at the registrar when DNSSEC signing is enabled"
  value       = var.enable_dns ? module.dns[0].dnssec_ds_record : null
}

output "media_bucket_arn" {
  description = "ARN of the encrypted S3 media bucket when enabled"
  value       = var.enable_media_bucket ? module.s3[0].bucket_arn : null
}

output "backup_bucket_name" {
  description = "Name of the immutable S3 database backup bucket when enabled"
  value       = var.enable_media_bucket && var.enable_backup_bucket ? module.s3[0].backup_bucket_name : null
}

output "backup_bucket_arn" {
  description = "ARN of the immutable S3 database backup bucket when enabled"
  value       = var.enable_media_bucket && var.enable_backup_bucket ? module.s3[0].backup_bucket_arn : null
}

output "backup_break_glass_role_arn" {
  description = "MFA-protected break-glass role ARN permitted to bypass backup Object Lock"
  value       = var.enable_media_bucket && var.enable_backup_bucket ? module.s3[0].backup_break_glass_role_arn : null
}

output "cloudwatch_exporter_role_arn" {
  description = "IRSA role ARN assumed by the observability cloudwatch-exporter ServiceAccount"
  value       = var.enable_cloudwatch_exporter_irsa ? module.security.cloudwatch_exporter_role_arn : null
}

output "security_findings_topic_arn" {
  description = "SNS topic ARN receiving GuardDuty and Security Hub findings from EventBridge"
  value       = module.security.security_findings_topic_arn
}
