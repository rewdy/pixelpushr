output "web_url" { value = module.platform.web_url }
output "api_health_url" { value = module.platform.api_health_url }
output "media_bucket" { value = module.platform.media_bucket }
output "web_bucket" { value = module.platform.web_bucket }
output "cloudfront_distribution_id" { value = module.platform.cloudfront_distribution_id }
output "migration_lambda_name" { value = module.platform.migration_lambda_name }
output "cognito_user_pool_id" { value = module.platform.cognito_user_pool_id }

output "using_dynamodb" { value = module.platform.using_dynamodb }
output "dynamodb_table_name" { value = module.platform.dynamodb_table_name }

output "import_lambda_name" { value = module.platform.import_lambda_name }

output "database_phase" { value = module.platform.database_phase }
output "maintenance_mode" { value = module.platform.maintenance_mode }

output "dynamodb_restore_table_name" { value = module.platform.dynamodb_restore_table_name }

output "postgres_api_lambda_name" { value = module.platform.postgres_api_lambda_name }

output "postgres_cleanup_lambda_name" { value = module.platform.postgres_cleanup_lambda_name }

output "production_api_id" { value = module.platform.production_api_id }

output "production_cleanup_rule" { value = module.platform.production_cleanup_rule }

output "dynamodb_api_lambda_name" { value = module.platform.dynamodb_api_lambda_name }

output "dynamodb_cleanup_lambda_name" { value = module.platform.dynamodb_cleanup_lambda_name }
