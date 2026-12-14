moved {
  from = aws_dynamodb_table.content[0]
  to   = aws_dynamodb_table.content
}

moved {
  from = aws_lambda_permission.dynamo_api[0]
  to   = aws_lambda_permission.dynamo_api
}

moved {
  from = aws_lambda_permission.dynamo_cleanup[0]
  to   = aws_lambda_permission.dynamo_cleanup
}

removed {
  from = terraform_data.retirement_authorization

  lifecycle {
    destroy = false
  }
}
