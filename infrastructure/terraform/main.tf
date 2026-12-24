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

  environment = var.environment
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
