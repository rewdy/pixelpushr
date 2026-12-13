variable "region" { type = string }
variable "environment" { type = string }
variable "domain_name" { type = string }
variable "route53_zone_id" { type = string }
variable "cloudfront_certificate_arn" { type = string }
variable "mail_from" { type = string }
variable "initial_owner_email" { type = string }
variable "lambda_zip_path" { type = string }
variable "vpc_cidr" { type = string }

variable "database_phase" {
  type    = string
  default = "postgres"
  validation {
    condition     = contains(["postgres", "stage", "dynamodb", "retired"], var.database_phase)
    error_message = "database_phase must be postgres, stage, dynamodb, or retired."
  }
}

variable "maintenance_mode" {
  type    = bool
  default = false
}

variable "allow_legacy_retirement" {
  type    = bool
  default = false
}

variable "dynamodb_restore_table_name" {
  type    = string
  default = ""
  validation {
    condition     = var.dynamodb_restore_table_name == "" || can(regex("^[a-zA-Z0-9_.-]{3,255}$", var.dynamodb_restore_table_name))
    error_message = "Provide a valid DynamoDB table name or leave it empty."
  }
}
