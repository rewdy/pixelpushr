locals {
  legacy_enabled = var.database_phase != "retired"
  use_dynamo     = contains(["dynamodb", "retired"], var.database_phase)
  dynamo_workers = var.database_phase == "postgres" ? {} : {
    api     = { handler = "dynamoLambda.handler", timeout = 30 }
    cleanup = { handler = "dynamoCleanupLambda.handler", timeout = 120 }
  }
  session_secret_arn = "arn:aws:secretsmanager:${var.region}:${data.aws_caller_identity.current.account_id}:secret:${local.name}/session-encryption-??????"
  active_dynamo_name = var.dynamodb_restore_table_name != "" ? var.dynamodb_restore_table_name : try(aws_dynamodb_table.content[0].name, null)
  active_dynamo_arn  = var.dynamodb_restore_table_name != "" ? "arn:aws:dynamodb:${var.region}:${data.aws_caller_identity.current.account_id}:table/${var.dynamodb_restore_table_name}" : try(aws_dynamodb_table.content[0].arn, null)
  dynamo_zip_path    = "${dirname(var.lambda_zip_path)}/dynamodb-lambda.zip"
}

resource "terraform_data" "retirement_authorization" {
  lifecycle {
    precondition {
      condition     = local.legacy_enabled || var.allow_legacy_retirement
      error_message = "Retiring the legacy stack requires allow_legacy_retirement."
    }
  }
}

resource "aws_dynamodb_table" "content" {
  count                       = var.database_phase == "postgres" ? 0 : 1
  name                        = "${local.name}-content"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "pk"
  range_key                   = "sk"
  deletion_protection_enabled = true

  point_in_time_recovery { enabled = true }
  ttl {
    attribute_name = "ttl"
    enabled        = true
  }
  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_iam_role" "dynamo" {
  for_each = local.dynamo_workers
  name     = "${local.name}-dynamo-${each.key}"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy_attachment" "dynamo_logging" {
  for_each   = local.dynamo_workers
  role       = aws_iam_role.dynamo[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "dynamo" {
  for_each = local.dynamo_workers
  name     = "${local.name}-dynamo-${each.key}"
  role     = aws_iam_role.dynamo[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = local.session_secret_arn },
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem", "dynamodb:ConditionCheckItem"]
        Resource = local.active_dynamo_arn
      },
      {
        Effect   = "Allow"
        Action   = each.key == "api" ? ["s3:PutObject", "s3:GetObject"] : ["s3:DeleteObject"]
        Resource = "${aws_s3_bucket.media.arn}/*"
      },
      ], each.key == "api" ? [
      { Effect = "Allow", Action = ["ses:SendEmail"], Resource = aws_sesv2_email_identity.invites.arn }
    ] : [])
  })
}

resource "aws_cloudwatch_log_group" "dynamo" {
  for_each          = local.dynamo_workers
  name              = "/aws/lambda/${local.name}-dynamo-${each.key}"
  retention_in_days = 14
}

resource "aws_lambda_function" "dynamo" {
  for_each                       = local.dynamo_workers
  function_name                  = "${local.name}-dynamo-${each.key}"
  filename                       = local.dynamo_zip_path
  source_code_hash               = filebase64sha256(local.dynamo_zip_path)
  handler                        = each.value.handler
  runtime                        = "nodejs22.x"
  role                           = aws_iam_role.dynamo[each.key].arn
  timeout                        = each.value.timeout
  memory_size                    = 512
  reserved_concurrent_executions = each.key == "api" ? 5 : 1
  environment {
    variables = merge(local.common_environment, {
      DYNAMODB_TABLE_NAME = local.active_dynamo_name
      MAINTENANCE_MODE    = var.maintenance_mode || !local.use_dynamo ? "on" : "off"
    })
  }
  depends_on = [aws_iam_role_policy_attachment.dynamo_logging, aws_iam_role_policy.dynamo, aws_cloudwatch_log_group.dynamo]
}

resource "aws_lambda_permission" "dynamo_api" {
  count         = length(local.dynamo_workers) == 0 ? 0 : 1
  statement_id  = "AllowApiGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.dynamo["api"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*"
}

resource "aws_lambda_permission" "dynamo_cleanup" {
  count         = length(local.dynamo_workers) == 0 ? 0 : 1
  statement_id  = "AllowScheduledCleanup"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.dynamo["cleanup"].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.media_cleanup.arn
}
