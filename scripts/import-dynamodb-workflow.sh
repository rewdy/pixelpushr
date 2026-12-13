#!/usr/bin/env bash
set -euo pipefail

# Run from the production GitHub Actions deployment job, after its guarded plan.
source_api="$(terraform -chdir=tf output -raw postgres_api_lambda_name)"
source_cleanup="$(terraform -chdir=tf output -raw postgres_cleanup_lambda_name)"
importer="$(terraform -chdir=tf output -raw import_lambda_name)"
web_url="$(terraform -chdir=tf output -raw web_url)"

verify_frozen_route() {
  local attempt status
  for attempt in {1..12}; do
    # A request without an Origin or session cannot write on the serving API.
    status="$(curl -sS --max-time 10 -X POST -D "$RUNNER_TEMP/maintenance-headers"       -o "$RUNNER_TEMP/maintenance-body" -w '%{http_code}' "$web_url/api/auth/logout")" || status=000
    if [[ "$status" == 503 ]] &&
      grep -qi '^retry-after: 30' "$RUNNER_TEMP/maintenance-headers" &&
      jq -e '.error.message == "Maintenance in progress. Try again shortly."' "$RUNNER_TEMP/maintenance-body" >/dev/null; then
      return
    fi
    sleep 5
  done
  echo "Production did not return the expected maintenance response."
  return 1
}

max_timeout=0
for function in "$source_api" "$source_cleanup" "$importer"; do
  aws lambda wait function-updated-v2 --function-name "$function"
  timeout="$(aws lambda get-function-configuration --function-name "$function"     --query '{maintenance:Environment.Variables.MAINTENANCE_MODE,timeout:Timeout}' --output json |
    jq -er 'select(.maintenance == "on") | .timeout')"
  if [[ "$function" != "$importer" ]] && (( timeout > max_timeout )); then
    max_timeout="$timeout"
  fi
done
verify_frozen_route
echo "Draining source invocations for $((max_timeout + 5)) seconds."
sleep "$((max_timeout + 5))"
verify_frozen_route

# Only a successful verification in this attempt may authorize a switch.
table="$(terraform -chdir=tf output -raw dynamodb_table_name)"
aws dynamodb delete-item --table-name "$table"   --key '{"pk":{"S":"MIGRATION"},"sk":{"S":"VERIFIED"}}'

# Keep raw Lambda errors out of the public Actions log.
AWS_MAX_ATTEMPTS=1 aws lambda invoke --function-name "$importer" --cli-read-timeout 650   --cli-binary-format raw-in-base64-out --payload '{"sourceWritesDrained":true}'   "$RUNNER_TEMP/dynamodb-import-result.json" > "$RUNNER_TEMP/dynamodb-import-status.json"

if ! jq -e '.StatusCode == 200 and (has("FunctionError") | not)'   "$RUNNER_TEMP/dynamodb-import-status.json" >/dev/null; then
  echo "DynamoDB import failed. PostgreSQL remains frozen. Check the importer logs before retrying or run resume-postgres."
  exit 1
fi

jq -e '
  select((.fingerprint | test("^[0-9a-f]{64}$")) and
    (.sourceVersion | type == "number") and
    (.collections.displays == .manifestsVerified) and
    (.verifiedAt | type == "string"))
  | {fingerprint, sourceVersion, identities, collections, manifestsVerified, verifiedAt}
' "$RUNNER_TEMP/dynamodb-import-result.json" > "$RUNNER_TEMP/dynamodb-import-report.json"

{
  echo "### DynamoDB import verified"
  echo
  echo 'PostgreSQL stays frozen and retains production traffic. The DynamoDB target remains read-only.'
  echo
  echo '~~~json'
  cat "$RUNNER_TEMP/dynamodb-import-report.json"
  echo '~~~'
} >> "$GITHUB_STEP_SUMMARY"
