# =============================================================================
# Larekmart Production-Grade Infrastructure Root Module
# =============================================================================

module "vpc" {
  source = "./modules/vpc"

  vpc_cidr                  = var.vpc_cidr
  environment               = var.environment
  availability_zones        = var.availability_zones
  cluster_name              = var.cluster_name
  enable_single_nat_gateway = var.enable_single_nat_gateway
}

module "eks" {
  source = "./modules/eks"

  cluster_name            = var.cluster_name
  cluster_version         = var.cluster_version
  environment             = var.environment
  vpc_id                  = module.vpc.vpc_id
  vpc_cidr                = var.vpc_cidr
  subnet_ids              = module.vpc.private_subnet_ids
  node_group_desired_size = var.node_group_desired_size
  node_group_min_size     = var.node_group_min_size
  node_group_max_size     = var.node_group_max_size
  node_instance_types     = var.node_instance_types
}

module "database" {
  source = "./modules/database"

  environment           = var.environment
  vpc_id                = module.vpc.vpc_id
  vpc_cidr              = var.vpc_cidr
  database_subnet_ids   = module.vpc.database_subnet_ids
  eks_worker_subnet_ids = module.vpc.private_subnet_ids
  db_instance_class     = var.db_instance_class
  db_allocated_storage  = var.db_allocated_storage
  create_read_replica   = var.db_create_read_replica
  redis_node_type       = var.redis_node_type
}

module "argocd" {
  source = "./modules/argocd"

  environment        = var.environment
  helm_chart_version = var.argocd_helm_version
  git_repo_url       = "https://github.com/taha123618/Larekmart.git"

  depends_on = [module.eks]
}

module "security" {
  source = "./modules/security"

  environment           = var.environment
  enable_cloudfront_waf = var.enable_cloudfront_waf

  # CloudWatch exporter IRSA (WAF metric export to Prometheus)
  enable_cloudwatch_exporter_irsa = var.enable_cloudwatch_exporter_irsa
  oidc_provider_arn               = module.eks.oidc_provider_arn
  oidc_provider_url               = module.eks.oidc_provider_url

  # GuardDuty / Security Hub findings routing
  enable_security_findings_routing        = var.enable_security_findings_routing
  security_findings_min_severity          = var.security_findings_min_severity
  security_findings_alert_email           = var.security_findings_alert_email
  security_findings_pagerduty_routing_key = var.security_findings_pagerduty_routing_key
  security_findings_slack_webhook_url     = var.security_findings_slack_webhook_url
}

module "karpenter" {
  source = "./modules/karpenter"
  count  = var.enable_karpenter ? 1 : 0

  cluster_name            = module.eks.cluster_name
  aws_region              = var.aws_region
  environment             = var.environment
  oidc_provider_arn       = module.eks.oidc_provider_arn
  oidc_provider_url       = module.eks.oidc_provider_url
  karpenter_version       = var.karpenter_version
  interruption_queue_name = var.karpenter_interruption_queue_name

  depends_on = [module.eks]
}

module "cdn" {
  source = "./modules/cdn"
  count  = var.enable_cdn ? 1 : 0

  environment        = var.environment
  origin_domain_name = var.cdn_origin_domain_name
  certificate_arn    = var.cdn_certificate_arn
  aliases            = var.cdn_aliases
  web_acl_arn        = module.security.cloudfront_waf_acl_arn
}

module "dns" {
  source = "./modules/dns"
  count  = var.enable_dns ? 1 : 0

  environment      = var.environment
  domain_name      = var.dns_domain_name
  create_zone      = var.dns_create_zone
  zone_id          = var.dns_zone_id
  record_name      = var.dns_record_name
  primary_target   = var.dns_primary_target
  secondary_target = var.dns_secondary_target
  enable_dnssec    = var.dns_enable_dnssec
}

module "s3" {
  source = "./modules/s3"
  count  = var.enable_media_bucket ? 1 : 0

  providers = {
    aws         = aws
    aws.replica = aws.replica
  }

  environment        = var.environment
  bucket_name        = var.media_bucket_name
  kms_key_arn        = var.media_kms_key_arn
  enable_replication = var.media_enable_replication
  replica_region     = var.media_replica_region

  enable_backup_bucket              = var.enable_backup_bucket
  backup_bucket_name                = var.backup_bucket_name
  backup_object_lock_mode           = var.backup_object_lock_mode
  backup_object_lock_retention_days = var.backup_object_lock_retention_days
}
