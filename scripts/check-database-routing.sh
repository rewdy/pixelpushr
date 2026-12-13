#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  postgres)
    api_output=postgres_api_lambda_name
    cleanup_output=postgres_cleanup_lambda_name
    ;;
  dynamodb)
    api_output=dynamodb_api_lambda_name
    cleanup_output=dynamodb_cleanup_lambda_name
    ;;
  *) exit 2 ;;
esac

api_id="$(terraform -chdir=tf output -raw production_api_id)"
rule="$(terraform -chdir=tf output -raw production_cleanup_rule)"
api="$(terraform -chdir=tf output -raw "$api_output")"
cleanup="$(terraform -chdir=tf output -raw "$cleanup_output")"

for attempt in {1..8}; do
  if aws apigatewayv2 get-integrations --api-id "$api_id" --output json |
    jq -e --arg name "$api" '
      .Items | length == 1 and
      (.[0].IntegrationUri | endswith(":function:" + $name + "/invocations"))
    ' >/dev/null &&
    aws events list-targets-by-rule --rule "$rule" --output json |
    jq -e --arg name "$cleanup" '
      .Targets | length == 1 and
      (.[0].Arn | endswith(":function:" + $name))
    ' >/dev/null; then
    exit 0
  fi
  sleep 3
done

echo "API Gateway and scheduled cleanup did not both point to $1."
exit 1
