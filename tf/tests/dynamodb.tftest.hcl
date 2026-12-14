mock_provider "aws" {
  override_during = plan

  mock_resource "aws_sesv2_email_identity" {
    defaults = {
      dkim_signing_attributes = { tokens = ["a", "b", "c"] }
    }
  }

  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "111122223333"
    }
  }
}

variables {
  environment                = "test"
  region                     = "us-east-1"
  domain_name                = "signage.example.com"
  route53_zone_id            = "Z000000000000001"
  cloudfront_certificate_arn = "arn:aws:acm:us-east-1:111122223333:certificate/11111111-2222-3333-4444-555555555555"
  mail_from                  = "invites@signage.example.com"
  initial_owner_email        = "owner@signage.example.com"
  lambda_zip_path            = "../artifacts/dynamodb-lambda.zip"
}

run "production_platform" {
  command = plan

  module {
    source = "./modules/platform"
  }

  assert {
    condition = (
      aws_dynamodb_table.content.billing_mode == "PAY_PER_REQUEST" &&
      aws_dynamodb_table.content.deletion_protection_enabled &&
      aws_dynamodb_table.content.point_in_time_recovery[0].enabled
    )
    error_message = "The application table must use protected on-demand storage with point-in-time recovery."
  }

  assert {
    condition = (
      length(aws_lambda_function.dynamo["api"].vpc_config) == 0 &&
      length(aws_lambda_function.dynamo["cleanup"].vpc_config) == 0 &&
      aws_lambda_function.dynamo["api"].environment[0].variables["DYNAMODB_TABLE_NAME"] == aws_dynamodb_table.content.name &&
      aws_lambda_function.dynamo["cleanup"].environment[0].variables["DYNAMODB_TABLE_NAME"] == aws_dynamodb_table.content.name
    )
    error_message = "The API and scheduled cleanup Lambdas must use DynamoDB outside a VPC."
  }
}
