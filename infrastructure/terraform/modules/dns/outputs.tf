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
