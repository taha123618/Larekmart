# ─────────────────────────────────────────────────────────────────────────────
# GuardDuty / Security Hub findings → EventBridge → SNS + Slack/PagerDuty
#
# Closes the SIEM gap documented in docs/SECURITY-OPERATIONS-SIEM.md:
#   - EventBridge rules match GuardDuty findings and imported Security Hub
#     findings at or above `security_findings_min_severity`.
#   - Matches fan out to an SNS topic (email ops subscriptions) and, when
#     configured, directly to PagerDuty Events API v2 and/or a Slack incoming
#     webhook through EventBridge API destinations with input transformers.
# Secrets (PagerDuty routing key, Slack webhook URL) are supplied via sensitive
# Terraform variables and never hardcoded.
# ─────────────────────────────────────────────────────────────────────────────

locals {
  create_findings_routing = var.enable_security_findings_routing
  findings_tags = {
    Environment = var.environment
    ManagedBy   = "Terraform"
    Project     = "Larekmart"
  }
  findings_rule_names = {
    guardduty   = "larekmart-${var.environment}-guardduty-findings"
    securityhub = "larekmart-${var.environment}-securityhub-findings"
  }
}

# ── Event ingestion rules ────────────────────────────────────────────────────

resource "aws_cloudwatch_event_rule" "guardduty_findings" {
  count = local.create_findings_routing ? 1 : 0

  name        = local.findings_rule_names.guardduty
  description = "Route GuardDuty findings at severity >= ${var.security_findings_min_severity} to the security findings topic and incident responders"

  event_pattern = jsonencode({
    source      = ["aws.guardduty"]
    detail-type = ["GuardDuty Finding"]
    detail = {
      severity = [
        {
          numeric = [">=", var.security_findings_min_severity]
        },
      ]
    }
  })

  tags = local.findings_tags
}

resource "aws_cloudwatch_event_rule" "securityhub_findings" {
  count = local.create_findings_routing ? 1 : 0

  name        = local.findings_rule_names.securityhub
  description = "Route imported Security Hub findings at normalized severity >= ${var.security_findings_min_severity} to the security findings topic and incident responders"

  event_pattern = jsonencode({
    source      = ["aws.securityhub"]
    detail-type = ["Security Hub Findings - Imported"]
    detail = {
      findings = {
        Severity = {
          Normalized = [
            {
              numeric = [">=", var.security_findings_min_severity]
            },
          ]
        }
        Workflow = {
          Status = ["NEW", "NOTIFIED"]
        }
      }
    }
  })

  tags = local.findings_tags
}

# ── SNS fan-out ──────────────────────────────────────────────────────────────

resource "aws_kms_key" "security_findings" {
  count = local.create_findings_routing ? 1 : 0

  description             = "Larekmart security findings SNS topic encryption key"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "EnableRootAccountPermissions"
        Effect    = "Allow"
        Principal = { AWS = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "AllowEventBridgePublish"
        Effect    = "Allow"
        Principal = { Service = "events.amazonaws.com" }
        Action    = ["kms:GenerateDataKey*", "kms:Decrypt"]
        Resource  = "*"
        Condition = {
          StringEquals = {
            "aws:SourceAccount" = data.aws_caller_identity.current.account_id
          }
        }
      },
      {
        Sid       = "AllowSnsEncryption"
        Effect    = "Allow"
        Principal = { Service = "sns.amazonaws.com" }
        Action    = ["kms:GenerateDataKey*", "kms:Decrypt"]
        Resource  = "*"
      },
    ]
  })

  tags = local.findings_tags
}

resource "aws_sns_topic" "security_findings" {
  count = local.create_findings_routing ? 1 : 0

  name              = "larekmart-${var.environment}-security-findings"
  kms_master_key_id = aws_kms_key.security_findings[0].arn
  tags              = local.findings_tags
}

resource "aws_sns_topic_policy" "security_findings" {
  count = local.create_findings_routing ? 1 : 0

  arn = aws_sns_topic.security_findings[0].arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowEventBridgeFindingsPublish"
        Effect    = "Allow"
        Principal = { Service = "events.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.security_findings[0].arn
        Condition = {
          StringEquals = {
            "aws:SourceAccount" = data.aws_caller_identity.current.account_id
          }
          ArnEquals = {
            "aws:SourceArn" = [
              aws_cloudwatch_event_rule.guardduty_findings[0].arn,
              aws_cloudwatch_event_rule.securityhub_findings[0].arn,
            ]
          }
        }
      }
    ]
  })
}

resource "aws_sns_topic_subscription" "security_findings_email" {
  count = local.create_findings_routing && var.security_findings_alert_email != "" ? 1 : 0

  topic_arn = aws_sns_topic.security_findings[0].arn
  protocol  = "email"
  endpoint  = var.security_findings_alert_email
}

resource "aws_cloudwatch_event_target" "guardduty_to_sns" {
  count = local.create_findings_routing ? 1 : 0

  rule      = aws_cloudwatch_event_rule.guardduty_findings[0].name
  target_id = "security-findings-sns"
  arn       = aws_sns_topic.security_findings[0].arn
}

resource "aws_cloudwatch_event_target" "securityhub_to_sns" {
  count = local.create_findings_routing ? 1 : 0

  rule      = aws_cloudwatch_event_rule.securityhub_findings[0].name
  target_id = "security-findings-sns"
  arn       = aws_sns_topic.security_findings[0].arn
}

# ── PagerDuty Events API v2 dispatch ─────────────────────────────────────────

locals {
  create_pagerduty = local.create_findings_routing && var.security_findings_pagerduty_routing_key != ""
  create_slack     = local.create_findings_routing && var.security_findings_slack_webhook_url != ""

  findings_input_paths = {
    source      = "$.source"
    detail_type = "$.detail-type"
    account     = "$.account"
    region      = "$.region"
  }
}

resource "aws_cloudwatch_event_connection" "pagerduty_findings" {
  count = local.create_pagerduty ? 1 : 0

  name               = "larekmart-${var.environment}-pagerduty-findings"
  description        = "Connection for EventBridge to invoke PagerDuty Events API v2"
  authorization_type = "API_KEY"

  auth_parameters {
    api_key {
      key   = "X-PagerDuty-Client"
      value = "larekmart-eventbridge"
    }
  }
}

resource "aws_cloudwatch_event_api_destination" "pagerduty_findings" {
  count = local.create_pagerduty ? 1 : 0

  name                             = "larekmart-${var.environment}-pagerduty-findings"
  description                      = "PagerDuty Events API v2 endpoint for GuardDuty/Security Hub findings"
  invocation_endpoint              = "https://events.pagerduty.com/v2/enqueue"
  http_method                      = "POST"
  invocation_rate_limit_per_second = 10
  connection_arn                   = aws_cloudwatch_event_connection.pagerduty_findings[0].arn
}

resource "aws_iam_role" "eventbridge_pagerduty" {
  count = local.create_pagerduty ? 1 : 0

  name = "larekmart-${var.environment}-eventbridge-pagerduty"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "events.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })

  tags = local.findings_tags
}

resource "aws_iam_role_policy" "eventbridge_pagerduty" {
  count = local.create_pagerduty ? 1 : 0

  name = "invoke-pagerduty-api-destination"
  role = aws_iam_role.eventbridge_pagerduty[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "events:InvokeApiDestination"
        Resource = aws_cloudwatch_event_api_destination.pagerduty_findings[0].arn
      }
    ]
  })
}

resource "aws_cloudwatch_event_target" "guardduty_to_pagerduty" {
  count = local.create_pagerduty ? 1 : 0

  rule      = aws_cloudwatch_event_rule.guardduty_findings[0].name
  target_id = "pagerduty-findings"
  arn       = aws_cloudwatch_event_api_destination.pagerduty_findings[0].arn
  role_arn  = aws_iam_role.eventbridge_pagerduty[0].arn

  input_transformer {
    input_paths = local.findings_input_paths
    input_template = jsonencode({
      routing_key  = var.security_findings_pagerduty_routing_key
      event_action = "trigger"
      dedup_key    = "<source>-<account>-<region>-guardduty"
      payload = {
        summary  = "GuardDuty finding in <account> (<region>) from <source>"
        source   = "larekmart-aws"
        severity = "critical"
        custom_details = {
          event_source = "<source>"
          detail_type  = "<detail_type>"
          account      = "<account>"
          region       = "<region>"
        }
      }
    })
  }

  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 3
  }
}

resource "aws_cloudwatch_event_target" "securityhub_to_pagerduty" {
  count = local.create_pagerduty ? 1 : 0

  rule      = aws_cloudwatch_event_rule.securityhub_findings[0].name
  target_id = "pagerduty-findings"
  arn       = aws_cloudwatch_event_api_destination.pagerduty_findings[0].arn
  role_arn  = aws_iam_role.eventbridge_pagerduty[0].arn

  input_transformer {
    input_paths = local.findings_input_paths
    input_template = jsonencode({
      routing_key  = var.security_findings_pagerduty_routing_key
      event_action = "trigger"
      dedup_key    = "<source>-<account>-<region>-securityhub"
      payload = {
        summary  = "Security Hub finding in <account> (<region>) from <source>"
        source   = "larekmart-aws"
        severity = "critical"
        custom_details = {
          event_source = "<source>"
          detail_type  = "<detail_type>"
          account      = "<account>"
          region       = "<region>"
        }
      }
    })
  }

  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 3
  }
}

# ── Slack incoming webhook dispatch ──────────────────────────────────────────

resource "aws_cloudwatch_event_connection" "slack_findings" {
  count = local.create_slack ? 1 : 0

  name               = "larekmart-${var.environment}-slack-findings"
  description        = "Connection for EventBridge to post security findings to Slack"
  authorization_type = "API_KEY"

  auth_parameters {
    api_key {
      key   = "Content-Type"
      value = "application/json"
    }
  }
}

resource "aws_cloudwatch_event_api_destination" "slack_findings" {
  count = local.create_slack ? 1 : 0

  name                             = "larekmart-${var.environment}-slack-findings"
  description                      = "Slack incoming webhook for GuardDuty/Security Hub findings"
  invocation_endpoint              = var.security_findings_slack_webhook_url
  http_method                      = "POST"
  invocation_rate_limit_per_second = 10
  connection_arn                   = aws_cloudwatch_event_connection.slack_findings[0].arn
}

resource "aws_iam_role" "eventbridge_slack" {
  count = local.create_slack ? 1 : 0

  name = "larekmart-${var.environment}-eventbridge-slack"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "events.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })

  tags = local.findings_tags
}

resource "aws_iam_role_policy" "eventbridge_slack" {
  count = local.create_slack ? 1 : 0

  name = "invoke-slack-api-destination"
  role = aws_iam_role.eventbridge_slack[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "events:InvokeApiDestination"
        Resource = aws_cloudwatch_event_api_destination.slack_findings[0].arn
      }
    ]
  })
}

resource "aws_cloudwatch_event_target" "guardduty_to_slack" {
  count = local.create_slack ? 1 : 0

  rule      = aws_cloudwatch_event_rule.guardduty_findings[0].name
  target_id = "slack-findings"
  arn       = aws_cloudwatch_event_api_destination.slack_findings[0].arn
  role_arn  = aws_iam_role.eventbridge_slack[0].arn

  input_transformer {
    input_paths = local.findings_input_paths
    input_template = jsonencode({
      text = ":rotating_light: *GuardDuty finding* — source `<source>`, account `<account>`, region `<region>`. Triage in GuardDuty and follow docs/SECURITY-OPERATIONS-SIEM.md."
    })
  }

  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 3
  }
}

resource "aws_cloudwatch_event_target" "securityhub_to_slack" {
  count = local.create_slack ? 1 : 0

  rule      = aws_cloudwatch_event_rule.securityhub_findings[0].name
  target_id = "slack-findings"
  arn       = aws_cloudwatch_event_api_destination.slack_findings[0].arn
  role_arn  = aws_iam_role.eventbridge_slack[0].arn

  input_transformer {
    input_paths = local.findings_input_paths
    input_template = jsonencode({
      text = ":rotating_light: *Security Hub finding* — source `<source>`, account `<account>`, region `<region>`. Triage in Security Hub and follow docs/SECURITY-OPERATIONS-SIEM.md."
    })
  }

  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 3
  }
}
