output "waf_acl_arn" {
  description = "ARN of the AWS WAF v2 Web ACL"
  value       = aws_wafv2_web_acl.main.arn
}

output "waf_acl_id" {
  description = "ID of the AWS WAF v2 Web ACL"
  value       = aws_wafv2_web_acl.main.id
}

output "cloudfront_waf_acl_arn" {
  description = "ARN of the CLOUDFRONT-scoped WAF v2 Web ACL when enabled"
  value       = var.enable_cloudfront_waf ? aws_wafv2_web_acl.cloudfront[0].arn : null
}

output "waf_log_group_name" {
  description = "CloudWatch Logs group receiving WAF v2 request logs (authorization/cookie redacted)"
  value       = aws_cloudwatch_log_group.waf.name
}

output "security_findings_topic_arn" {
  description = "SNS topic receiving GuardDuty and Security Hub findings routed by EventBridge"
  value       = var.enable_security_findings_routing ? aws_sns_topic.security_findings[0].arn : null
}

output "security_findings_guardduty_rule_arn" {
  description = "EventBridge rule ARN routing GuardDuty findings to the security findings topic"
  value       = var.enable_security_findings_routing ? aws_cloudwatch_event_rule.guardduty_findings[0].arn : null
}

output "security_findings_securityhub_rule_arn" {
  description = "EventBridge rule ARN routing imported Security Hub findings to the security findings topic"
  value       = var.enable_security_findings_routing ? aws_cloudwatch_event_rule.securityhub_findings[0].arn : null
}
