output "controller_role_arn" {
  description = "IAM role ARN bound to the karpenter controller ServiceAccount"
  value       = aws_iam_role.controller.arn
}

output "node_role_name" {
  description = "IAM role name assumed by Karpenter-provisioned EC2 nodes"
  value       = aws_iam_role.node.name
}

output "node_instance_profile_name" {
  description = "Instance profile attached to Karpenter-provisioned EC2 nodes"
  value       = aws_iam_instance_profile.node.name
}
