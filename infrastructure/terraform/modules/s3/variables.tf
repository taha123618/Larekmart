variable "environment" {
  description = "Deployment environment name"
  type        = string
}

variable "bucket_name" {
  description = "Globally unique media bucket name"
  type        = string
}

variable "versioning_enabled" {
  description = "Enable S3 versioning on the media bucket"
  type        = bool
  default     = true
}

variable "kms_key_arn" {
  description = "Optional KMS key ARN for SSE-KMS. Uses SSE-S3 (AES256) when null"
  type        = string
  default     = null
}

variable "enable_replication" {
  description = "Create a replica bucket in replica_region and replicate objects"
  type        = bool
  default     = false
}

variable "replica_region" {
  description = "Region for the replica bucket (requires the aws.replica provider alias)"
  type        = string
  default     = "eu-west-1"
}
