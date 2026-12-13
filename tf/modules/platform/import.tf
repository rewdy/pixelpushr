locals {
  import_enabled = contains(["stage", "dynamodb"], var.database_phase)
}

resource "aws_iam_role" "import" {
  count              = local.import_enabled ? 1 : 0
  name               = "${local.name}-dynamo-import"
  assume_role_policy = aws_iam_role.lambda[0].assume_role_policy
}

resource "aws_iam_role_policy_attachment" "import" {
  for_each = local.import_enabled ? {
    logs = "AWSLambdaBasicExecutionRole"
    vpc  = "AWSLambdaVPCAccessExecutionRole"
  } : {}
  role       = aws_iam_role.import[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/${each.value}"
}

resource "aws_iam_role_policy" "import" {
  count = local.import_enabled ? 1 : 0
  name  = "${local.name}-dynamo-import"
  role  = aws_iam_role.import[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = aws_db_instance.main[0].master_user_secret[0].secret_arn },
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:BatchWriteItem", "dynamodb:ConditionCheckItem"]
        Resource = aws_dynamodb_table.content[0].arn
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "import" {
  count             = local.import_enabled ? 1 : 0
  name              = "/aws/lambda/${local.name}-dynamo-import"
  retention_in_days = 14
}

resource "aws_lambda_function" "import" {
  count                          = local.import_enabled ? 1 : 0
  function_name                  = "${local.name}-dynamo-import"
  filename                       = var.lambda_zip_path
  source_code_hash               = filebase64sha256(var.lambda_zip_path)
  handler                        = "importLambda.handler"
  runtime                        = "nodejs22.x"
  role                           = aws_iam_role.import[0].arn
  timeout                        = 600
  memory_size                    = 512
  reserved_concurrent_executions = 1
  environment {
    variables = merge(local.lambda_environment, {
      DYNAMODB_TABLE_NAME = aws_dynamodb_table.content[0].name
      DATABASE_PHASE      = var.database_phase
      CUTOVER_MAINTENANCE = var.maintenance_mode ? "on" : "off"
    })
  }
  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.lambda[0].id]
  }
  depends_on = [aws_iam_role_policy_attachment.import, aws_iam_role_policy.import, aws_cloudwatch_log_group.import]
}
