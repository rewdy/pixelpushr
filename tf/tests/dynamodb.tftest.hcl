mock_provider "aws" {
  override_during = plan

  mock_resource "aws_db_instance" {
    defaults = {
      master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:us-east-1:111122223333:secret:db-example" }]
    }
  }

  mock_resource "aws_sesv2_email_identity" {
    defaults = {
      dkim_signing_attributes = { tokens = ["a", "b", "c"] }
    }
  }

  mock_data "aws_availability_zones" {
    defaults = {
      names = ["us-east-1a", "us-east-1b"]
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
  lambda_zip_path            = "../artifacts/lambda.zip"
  vpc_cidr                   = "10.84.0.0/16"
}

run "stage" {
  command = plan

  module {
    source = "./modules/platform"
  }

  override_resource {
    target          = aws_sesv2_email_identity.invites
    override_during = plan
    values = {
      dkim_signing_attributes = { tokens = ["a", "b", "c"] }
    }
  }

  variables {
    database_phase   = "stage"
    maintenance_mode = true
  }

  assert {
    condition = (
      length(aws_db_instance.main) == 1 &&
      length(aws_nat_gateway.main) == 1 &&
      !output.using_dynamodb
    )
    error_message = "Staging must retain the serving PostgreSQL stack."
  }

  assert {
    condition = (
      length(aws_lambda_function.dynamo["api"].vpc_config) == 0 &&
      aws_lambda_function.dynamo["api"].environment[0].variables["MAINTENANCE_MODE"] == "on"
    )
    error_message = "The staged DynamoDB API must be read-only and operate outside the VPC."
  }
}

run "clean_dynamodb" {
  command = plan

  module {
    source = "./modules/platform"
  }

  override_resource {
    target          = aws_sesv2_email_identity.invites
    override_during = plan
    values = {
      dkim_signing_attributes = { tokens = ["a", "b", "c"] }
    }
  }

  variables {
    database_phase          = "retired"
    allow_legacy_retirement = true
  }

  assert {
    condition = (
      length(aws_db_instance.main) == 0 &&
      length(aws_nat_gateway.main) == 0 &&
      length(aws_eip.nat) == 0 &&
      length(aws_lambda_function.migrate) == 0 &&
      length(aws_vpc.main) == 0 &&
      output.using_dynamodb
    )
    error_message = "A clean DynamoDB installation must omit the legacy database and networking."
  }

  assert {
    condition = (
      aws_dynamodb_table.content[0].billing_mode == "PAY_PER_REQUEST" &&
      aws_dynamodb_table.content[0].deletion_protection_enabled &&
      length(aws_lambda_function.dynamo["cleanup"].vpc_config) == 0
    )
    error_message = "The target table must use protected on-demand storage and networking-free cleanup."
  }
}

run "switch_keep_source" {
  command = plan

  module {
    source = "./modules/platform"
  }

  variables {
    database_phase   = "dynamodb"
    maintenance_mode = true
  }

  assert {
    condition = (
      output.using_dynamodb &&
      length(aws_db_instance.main) == 1 &&
      aws_lambda_function.api[0].environment[0].variables["MAINTENANCE_MODE"] == "on" &&
      aws_lambda_function.dynamo["api"].environment[0].variables["MAINTENANCE_MODE"] == "on" &&
      length(aws_lambda_function.import) == 1
    )
    error_message = "The cutover phase must keep the source frozen until retirement and retain the importer for read-only verification."
  }
}

run "restore_existing_table" {
  command = plan

  module {
    source = "./modules/platform"
  }

  variables {
    database_phase              = "retired"
    allow_legacy_retirement     = true
    dynamodb_restore_table_name = "pixelpushr-restored"
  }

  assert {
    condition = (
      output.dynamodb_table_name == "pixelpushr-restored" &&
      aws_lambda_function.dynamo["api"].environment[0].variables["DYNAMODB_TABLE_NAME"] == "pixelpushr-restored" &&
      length(aws_dynamodb_table.content) == 1
    )
    error_message = "Restoring must route traffic to the verified table while keeping the original table."
  }
}
