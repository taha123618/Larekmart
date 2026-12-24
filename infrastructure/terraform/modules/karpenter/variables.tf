variable "cluster_name" {
  description = "EKS cluster name (used for IAM naming and karpenter.sh/discovery tags)"
  type        = string
}

variable "aws_region" {
  description = "AWS region for SQS interruption queue policy scope"
  type        = string
}

variable "environment" {
  description = "Deployment environment name"
  type        = string
}

variable "oidc_provider_arn" {
  description = "ARN of the EKS cluster OIDC provider for IRSA"
  type        = string
}

variable "oidc_provider_url" {
  description = "URL (without https://) of the EKS cluster OIDC provider"
  type        = string
}

variable "karpenter_version" {
  description = "Karpenter Helm chart version"
  type        = string
  default     = "1.1.0"
}

variable "interruption_queue_name" {
  description = "SQS queue name used by Karpenter for spot/on-demand interruption handling"
  type        = string
  default     = "larekmart-karpenter-interruption"
}
