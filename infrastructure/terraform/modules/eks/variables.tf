variable "cluster_name" {
  description = "EKS Cluster Name"
  type        = string
}

variable "cluster_version" {
  description = "Kubernetes Version"
  type        = string
}

variable "environment" {
  description = "Environment name"
  type        = string
}

variable "vpc_id" {
  description = "VPC ID where EKS will be launched"
  type        = string
}

variable "vpc_cidr" {
  description = "VPC CIDR block allowed for cluster security group egress"
  type        = string
}

variable "subnet_ids" {
  description = "Subnet IDs for EKS control plane and worker nodes"
  type        = list(string)
}

variable "node_group_desired_size" {
  description = "Desired number of worker nodes"
  type        = number
}

variable "node_group_min_size" {
  description = "Minimum number of worker nodes"
  type        = number
}

variable "node_group_max_size" {
  description = "Maximum number of worker nodes"
  type        = number
}

variable "node_instance_types" {
  description = "Instance types for worker nodes"
  type        = list(string)
}

variable "endpoint_public_access" {
  description = "Whether the EKS Kubernetes API server endpoint is publicly reachable (disabled in prod)"
  type        = bool
  default     = false
}

variable "public_access_cidrs" {
  description = "Allowed CIDR blocks when endpoint_public_access is enabled"
  type        = list(string)
  default     = []
}
