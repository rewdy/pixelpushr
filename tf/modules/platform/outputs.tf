output "web_url" { value = "https://${var.domain_name}" }
output "api_health_url" { value = "https://${var.domain_name}/api/health" }
output "media_bucket" { value = aws_s3_bucket.media.bucket }
output "web_bucket" { value = aws_s3_bucket.web.bucket }
output "cloudfront_distribution_id" { value = aws_cloudfront_distribution.web.id }
output "migration_lambda_name" { value = try(aws_lambda_function.migrate[0].function_name, "") }
output "cognito_user_pool_id" { value = aws_cognito_user_pool.admin.id }

output "using_dynamodb" { value = local.use_dynamo }
output "dynamodb_table_name" { value = local.active_dynamo_name }

output "import_lambda_name" { value = try(aws_lambda_function.import[0].function_name, null) }

output "database_phase" { value = var.database_phase }
output "maintenance_mode" { value = var.maintenance_mode }

output "dynamodb_restore_table_name" { value = var.dynamodb_restore_table_name }

output "postgres_api_lambda_name" { value = try(aws_lambda_function.api[0].function_name, null) }

output "postgres_cleanup_lambda_name" { value = try(aws_lambda_function.media_cleanup[0].function_name, null) }

output "production_api_id" { value = aws_apigatewayv2_api.api.id }

output "production_cleanup_rule" { value = aws_cloudwatch_event_rule.media_cleanup.name }

output "dynamodb_api_lambda_name" { value = try(aws_lambda_function.dynamo["api"].function_name, null) }

output "dynamodb_cleanup_lambda_name" { value = try(aws_lambda_function.dynamo["cleanup"].function_name, null) }
