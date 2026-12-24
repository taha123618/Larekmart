# ─────────────────────────────────────────────────────────────────────────────
# Route 53 failover DNS for active-passive regional gateways
# ─────────────────────────────────────────────────────────────────────────────

locals {
  zone_id = var.create_zone ? aws_route53_zone.main[0].zone_id : var.zone_id
}

resource "aws_route53_zone" "main" {
  count = var.create_zone ? 1 : 0
  name  = var.domain_name

  tags = {
    Environment = var.environment
    ManagedBy   = "Terraform"
    Project     = "Larekmart"
  }
}

resource "aws_route53_health_check" "primary" {
  fqdn              = var.primary_target
  port              = 443
  type              = "HTTPS"
  resource_path     = var.health_check_path
  failure_threshold = 3
  request_interval  = 30

  tags = {
    Environment = var.environment
    ManagedBy   = "Terraform"
    Project     = "Larekmart"
  }
}

resource "aws_route53_record" "primary" {
  zone_id         = local.zone_id
  name            = var.record_name
  type            = "CNAME"
  ttl             = 60
  set_identifier  = "primary"
  health_check_id = aws_route53_health_check.primary.id
  records         = [var.primary_target]

  failover_routing_policy {
    type = "PRIMARY"
  }
}

resource "aws_route53_record" "secondary" {
  zone_id        = local.zone_id
  name           = var.record_name
  type           = "CNAME"
  ttl            = 60
  set_identifier = "secondary"
  records        = [var.secondary_target]

  failover_routing_policy {
    type = "SECONDARY"
  }
}
