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
