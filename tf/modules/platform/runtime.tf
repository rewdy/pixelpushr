resource "aws_cognito_user_pool" "admin" {
  name                     = "${local.name}-admins"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  password_policy {
    minimum_length    = 12
    require_lowercase = true
    require_uppercase = true
    require_numbers   = true
    require_symbols   = false
  }
  admin_create_user_config { allow_admin_create_user_only = false }
}

resource "aws_cognito_user_pool_client" "web" {
  name                          = "${local.name}-web"
  user_pool_id                  = aws_cognito_user_pool.admin.id
  generate_secret               = false
  prevent_user_existence_errors = "ENABLED"
  explicit_auth_flows           = ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_USER_SRP_AUTH"]
  access_token_validity         = 15
  id_token_validity             = 15
  refresh_token_validity        = 7
  enable_token_revocation       = true
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 30
  }
}

resource "aws_sesv2_email_identity" "invites" {
  email_identity = var.domain_name
  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

resource "aws_route53_record" "ses_dkim" {
  count   = 3
  zone_id = var.route53_zone_id
  name    = "${local.ses_dkim_tokens[count.index]}._domainkey.${var.domain_name}"
  type    = "CNAME"
  ttl     = 300
  records = ["${local.ses_dkim_tokens[count.index]}.dkim.amazonses.com"]
}

locals {
  name            = "pixelpushr-${var.environment}-${var.region}"
  ses_dkim_tokens = sort(tolist(one(aws_sesv2_email_identity.invites.dkim_signing_attributes).tokens))
}

locals {
  common_environment = {
    SESSION_ENCRYPTION_SECRET_ID = data.aws_secretsmanager_secret.session.name
    APP_ENV                      = "production"
    AUTH_MODE                    = "cognito"
    COGNITO_USER_POOL_ID         = aws_cognito_user_pool.admin.id
    COGNITO_CLIENT_ID            = aws_cognito_user_pool_client.web.id
    PUBLIC_WEB_URL               = "https://${var.domain_name}"
    MAIL_FROM                    = var.mail_from
    INITIAL_OWNER_EMAIL          = var.initial_owner_email
    MEDIA_STORAGE                = "s3"
    MEDIA_BUCKET                 = aws_s3_bucket.media.bucket
    MEDIA_PUBLIC_URL             = "https://${var.domain_name}/media"
  }
}

resource "aws_cloudwatch_event_rule" "media_cleanup" {
  name                = "${local.name}-media-cleanup"
  schedule_expression = "rate(1 day)"
}

resource "aws_cloudwatch_event_target" "media_cleanup" {
  rule = aws_cloudwatch_event_rule.media_cleanup.name
  arn  = aws_lambda_function.dynamo["cleanup"].arn
}

resource "aws_apigatewayv2_api" "api" {
  name          = "${local.name}-http"
  protocol_type = "HTTP"
}
resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.dynamo["api"].invoke_arn
  payload_format_version = "2.0"
}
resource "aws_apigatewayv2_route" "api" {
  api_id    = aws_apigatewayv2_api.api.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}
resource "aws_apigatewayv2_stage" "api" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true
}
