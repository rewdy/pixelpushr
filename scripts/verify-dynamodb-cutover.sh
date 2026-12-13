#!/usr/bin/env bash
set -euo pipefail

bash scripts/check-database-routing.sh dynamodb
importer="$(terraform -chdir=tf output -raw import_lambda_name)"
aws lambda wait function-updated-v2 --function-name "$importer"

AWS_MAX_ATTEMPTS=1 aws lambda invoke --function-name "$importer" --cli-read-timeout 650   --cli-binary-format raw-in-base64-out --payload '{"verifyPublic":true}'   "$RUNNER_TEMP/public-parity-result.json" > "$RUNNER_TEMP/public-parity-status.json"

if ! jq -e '.StatusCode == 200 and (has("FunctionError") | not)'   "$RUNNER_TEMP/public-parity-status.json" >/dev/null; then
  echo "Public manifest verification failed. DynamoDB writes remain disabled."
  exit 1
fi

jq -e 'select((.manifestsVerified | type == "number") and (.verifiedAt | type == "string"))
  | {manifestsVerified, verifiedAt}' "$RUNNER_TEMP/public-parity-result.json"
