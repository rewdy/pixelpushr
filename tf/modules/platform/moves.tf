moved {
  from = aws_vpc.main
  to   = aws_vpc.main[0]
}

moved {
  from = aws_internet_gateway.main
  to   = aws_internet_gateway.main[0]
}

moved {
  from = aws_eip.nat
  to   = aws_eip.nat[0]
}

moved {
  from = aws_nat_gateway.main
  to   = aws_nat_gateway.main[0]
}

moved {
  from = aws_route_table.public
  to   = aws_route_table.public[0]
}

moved {
  from = aws_route.public
  to   = aws_route.public[0]
}

moved {
  from = aws_route_table.private
  to   = aws_route_table.private[0]
}

moved {
  from = aws_route.private
  to   = aws_route.private[0]
}

moved {
  from = aws_security_group.lambda
  to   = aws_security_group.lambda[0]
}

moved {
  from = aws_security_group.database
  to   = aws_security_group.database[0]
}

moved {
  from = aws_db_subnet_group.main
  to   = aws_db_subnet_group.main[0]
}

moved {
  from = aws_db_instance.main
  to   = aws_db_instance.main[0]
}

moved {
  from = aws_cloudwatch_log_group.migrate
  to   = aws_cloudwatch_log_group.migrate[0]
}

moved {
  from = aws_lambda_function.migrate
  to   = aws_lambda_function.migrate[0]
}

moved {
  from = aws_iam_role_policy_attachment.vpc
  to   = aws_iam_role_policy_attachment.vpc[0]
}

moved {
  from = aws_iam_role_policy.app
  to   = aws_iam_role_policy.app[0]
}

moved {
  from = aws_iam_role_policy_attachment.basic
  to   = aws_iam_role_policy_attachment.basic[0]
}

moved {
  from = aws_iam_role.lambda
  to   = aws_iam_role.lambda[0]
}

moved {
  from = aws_lambda_function.api
  to   = aws_lambda_function.api[0]
}

moved {
  from = aws_lambda_function.media_cleanup
  to   = aws_lambda_function.media_cleanup[0]
}

moved {
  from = aws_lambda_permission.api_gateway
  to   = aws_lambda_permission.api_gateway[0]
}

moved {
  from = aws_lambda_permission.media_cleanup_schedule
  to   = aws_lambda_permission.media_cleanup_schedule[0]
}

moved {
  from = aws_cloudwatch_log_group.api
  to   = aws_cloudwatch_log_group.api[0]
}

moved {
  from = aws_cloudwatch_log_group.media_cleanup
  to   = aws_cloudwatch_log_group.media_cleanup[0]
}
