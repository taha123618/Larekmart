# ─────────────────────────────────────────────────────────────────────────────
# WAF v2 logging → CloudWatch Logs
#
# WAF log group names must start with "aws-waf-logs-". Authorization and Cookie
# headers are redacted before delivery so signed URLs, bearer tokens, and
# session cookies never land in the SIEM log store.
# ─────────────────────────────────────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "waf" {
  name              = "aws-waf-logs-larekmart-${var.environment}"
  retention_in_days = var.waf_log_retention_days

  tags = {
    Environment = var.environment
    ManagedBy   = "Terraform"
    Project     = "Larekmart"
  }
}

resource "aws_cloudwatch_log_resource_policy" "waf" {
  policy_name = "larekmart-waf-logging-${var.environment}"
  policy_document = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AWSWAFLogDelivery"
        Effect    = "Allow"
        Principal = { Service = "delivery.logs.amazonaws.com" }
        Action    = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource  = ["${aws_cloudwatch_log_group.waf.arn}:*"]
        Condition = {
          StringEquals = {
            "aws:SourceAccount" = data.aws_caller_identity.current.account_id
          }
          ArnLike = {
            "aws:SourceArn" = "arn:${data.aws_partition.current.partition}:logs:${data.aws_region.current_security.name}:${data.aws_caller_identity.current.account_id}:log-group:aws-waf-logs-larekmart-${var.environment}:*"
          }
        }
      }
    ]
  })
}

resource "aws_wafv2_web_acl_logging_configuration" "main" {
  resource_arn            = aws_wafv2_web_acl.main.arn
  log_destination_configs = [aws_cloudwatch_log_group.waf.arn]

  redacted_fields {
    single_header {
      name = "authorization"
    }
  }

  redacted_fields {
    single_header {
      name = "cookie"
    }
  }

  depends_on = [aws_cloudwatch_log_resource_policy.waf]
}

resource "aws_wafv2_web_acl_logging_configuration" "cloudfront" {
  count = var.enable_cloudfront_waf ? 1 : 0

  resource_arn            = aws_wafv2_web_acl.cloudfront[0].arn
  log_destination_configs = [aws_cloudwatch_log_group.waf.arn]

  redacted_fields {
    single_header {
      name = "authorization"
    }
  }

  redacted_fields {
    single_header {
      name = "cookie"
    }
  }

  depends_on = [aws_cloudwatch_log_resource_policy.waf]
}
