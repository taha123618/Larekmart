output "bucket_name" {
  description = "Media bucket name"
  value       = aws_s3_bucket.media.bucket
}

output "bucket_arn" {
  description = "Media bucket ARN"
  value       = aws_s3_bucket.media.arn
}

output "replica_bucket_arn" {
  description = "Replica bucket ARN when replication is enabled"
  value       = var.enable_replication ? aws_s3_bucket.replica[0].arn : null
}

output "backup_bucket_name" {
  description = "Immutable database backup bucket name when enabled"
  value       = var.enable_backup_bucket ? aws_s3_bucket.backups[0].bucket : null
}

output "backup_bucket_arn" {
  description = "Immutable database backup bucket ARN when enabled"
  value       = var.enable_backup_bucket ? aws_s3_bucket.backups[0].arn : null
}

output "backup_break_glass_role_arn" {
  description = "MFA-protected break-glass role ARN permitted to bypass backup Object Lock"
  value       = var.enable_backup_bucket ? aws_iam_role.backup_break_glass[0].arn : null
}
