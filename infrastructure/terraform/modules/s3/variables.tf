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

variable "enable_backup_bucket" {
  description = "Create the immutable database backup bucket with S3 Object Lock"
  type        = bool
  default     = true
}

variable "backup_bucket_name" {
  description = "Globally unique backup bucket name. Defaults to <bucket_name>-backups"
  type        = string
  default     = ""
}

variable "backup_object_lock_mode" {
  description = "Default S3 Object Lock retention mode for backups (GOVERNANCE or COMPLIANCE)"
  type        = string
  default     = "GOVERNANCE"

  validation {
    condition     = contains(["GOVERNANCE", "COMPLIANCE"], var.backup_object_lock_mode)
    error_message = "backup_object_lock_mode must be GOVERNANCE or COMPLIANCE."
  }
}

variable "backup_object_lock_retention_days" {
  description = "Default S3 Object Lock retention period in days for backup objects"
  type        = number
  default     = 30

  validation {
    condition     = var.backup_object_lock_retention_days >= 1
    error_message = "backup_object_lock_retention_days must be at least 1 day."
  }
}
