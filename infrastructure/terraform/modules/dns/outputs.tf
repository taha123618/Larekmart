output "zone_id" {
  description = "Route 53 hosted zone ID used by the failover records"
  value       = local.zone_id
}

output "name_servers" {
  description = "Hosted zone name servers when this module creates the zone"
  value       = var.create_zone ? aws_route53_zone.main[0].name_servers : []
}

output "primary_health_check_id" {
  description = "Health check ID gating the primary failover record"
  value       = aws_route53_health_check.primary.id
}

output "dnssec_enabled" {
  description = "Whether DNSSEC signing is enabled for the created hosted zone"
  value       = local.dnssec_enabled
}

output "dnssec_kms_key_arn" {
  description = "ARN of the Route 53 DNSSEC KMS signing key when enabled"
  value       = local.dnssec_enabled ? aws_kms_key.dnssec[0].arn : null
}

output "dnssec_ds_record" {
  description = "DS record to publish at the parent registrar when DNSSEC signing is enabled"
  value       = local.dnssec_enabled ? aws_route53_key_signing_key.main[0].ds_record : null
}
