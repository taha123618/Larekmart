# ─────────────────────────────────────────────────────────────────────────────
# Route 53 DNSSEC signing (optional, created hosted zones only)
#
# The Route 53 DNSSEC KMS key must be in us-east-1 with an ECC_NIST_P256
# SIGN_VERIFY key. Enabling signing does not break resolution on its own; the
# parent zone must publish the DS record at the registrar for validators to
# enforce DNSSEC. See docs/DEVSECOPS-RUNBOOKS.md § 11.
# ─────────────────────────────────────────────────────────────────────────────

data "aws_region" "dnssec" {
  count = var.create_zone && var.enable_dnssec ? 1 : 0
}

locals {
  dnssec_enabled = var.create_zone && var.enable_dnssec
}

# Route 53 DNSSEC signing keys are asymmetric SIGN_VERIFY keys; rotation requires
# a coordinated DNSKEY/DS rollover and cannot use automatic annual rotation.
resource "aws_kms_key" "dnssec" { # nosemgrep
  count = local.dnssec_enabled ? 1 : 0

  customer_master_key_spec = "ECC_NIST_P256"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = 7
  description              = "Route 53 DNSSEC signing key for ${var.domain_name}"

  lifecycle {
    precondition {
      condition     = data.aws_region.dnssec[0].name == "us-east-1"
      error_message = "Route 53 DNSSEC KMS keys must be created in us-east-1."
    }
  }

  tags = {
    Environment = var.environment
    ManagedBy   = "Terraform"
    Project     = "Larekmart"
  }
}

resource "aws_kms_alias" "dnssec" {
  count         = local.dnssec_enabled ? 1 : 0
  name          = "alias/larekmart-dnssec-${var.environment}"
  target_key_id = aws_kms_key.dnssec[0].key_id
}

resource "aws_route53_key_signing_key" "main" {
  count = local.dnssec_enabled ? 1 : 0

  hosted_zone_id             = aws_route53_zone.main[0].id
  key_management_service_arn = aws_kms_key.dnssec[0].arn
  name                       = "${replace(var.domain_name, ".", "-")}-ksk"
}

resource "aws_route53_hosted_zone_dnssec" "main" {
  count = local.dnssec_enabled ? 1 : 0

  hosted_zone_id = aws_route53_zone.main[0].id

  depends_on = [aws_route53_key_signing_key.main]
}
