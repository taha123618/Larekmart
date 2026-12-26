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
