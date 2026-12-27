# ─────────────────────────────────────────────────────────────────────────────
# CloudWatch Exporter IRSA
#
# Grants the in-cluster cloudwatch-exporter (namespace observability,
# ServiceAccount cloudwatch-exporter — see
# infrastructure/kubernetes/observability/monitoring/cloudwatch-exporter.yaml)
# read-only CloudWatch permissions so it can export AWS WAF v2
# BlockedRequests/AllowedRequests metrics as `aws_wafv2_blocked_requests_sum`.
# ─────────────────────────────────────────────────────────────────────────────

locals {
  create_cloudwatch_exporter_irsa = var.enable_cloudwatch_exporter_irsa && var.oidc_provider_arn != "" && var.oidc_provider_url != ""
  cloudwatch_exporter_oidc_issuer = replace(var.oidc_provider_url, "https://", "")
  cloudwatch_exporter_tags = {
    Environment = var.environment
    ManagedBy   = "Terraform"
    Project     = "Larekmart"
  }
}

resource "aws_iam_role" "cloudwatch_exporter" {
  count = local.create_cloudwatch_exporter_irsa ? 1 : 0

  name = "larekmart-cloudwatch-exporter"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Federated = var.oidc_provider_arn
        }
        Action = "sts:AssumeRoleWithWebIdentity"
        Condition = {
          StringEquals = {
            "${local.cloudwatch_exporter_oidc_issuer}:aud" = "sts.amazonaws.com"
            "${local.cloudwatch_exporter_oidc_issuer}:sub" = "system:serviceaccount:observability:cloudwatch-exporter"
          }
        }
      }
    ]
  })

  tags = local.cloudwatch_exporter_tags
}

resource "aws_iam_role_policy" "cloudwatch_exporter" {
  count = local.create_cloudwatch_exporter_irsa ? 1 : 0

  name = "larekmart-cloudwatch-exporter-read-metrics"
  role = aws_iam_role.cloudwatch_exporter[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ReadCloudWatchWafMetrics"
        Effect = "Allow"
        Action = [
          "cloudwatch:ListMetrics",
          "cloudwatch:GetMetricStatistics",
          "cloudwatch:GetMetricData",
          "tag:GetResources",
        ]
        Resource = "*"
      }
    ]
  })
}

output "cloudwatch_exporter_role_arn" {
  description = "ARN of the IRSA role assumed by the cloudwatch-exporter ServiceAccount (null when IRSA is disabled)"
  value       = local.create_cloudwatch_exporter_irsa ? aws_iam_role.cloudwatch_exporter[0].arn : null
}
