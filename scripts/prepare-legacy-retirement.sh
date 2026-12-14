#!/usr/bin/env bash
set -euo pipefail

# This script runs inside the normal production deployment after detecting
# the reviewed DynamoDB-to-retired change in the Terraform configuration.
bash scripts/check-database-routing.sh dynamodb
table="$(terraform -chdir=tf output -raw dynamodb_table_name)"
aws dynamodb get-item --consistent-read --table-name "$table" \
  --key '{"pk":{"S":"MIGRATION"},"sk":{"S":"WRITES_AUTHORIZED"}}' |
  jq -e '.Item.runId.S | length > 0' >/dev/null
aws dynamodb describe-continuous-backups --table-name "$table" |
  jq -e '.ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus == "ENABLED"' >/dev/null

active_api="$(terraform -chdir=tf output -raw dynamodb_api_lambda_name)"
active_cleanup="$(terraform -chdir=tf output -raw dynamodb_cleanup_lambda_name)"
prefix="${active_api%-dynamo-api}"
db="${prefix}-postgres"
snapshot="${prefix}-final"

# Keep the exact deployed DynamoDB code during the infrastructure-only apply.
# ZIP timestamps can differ across CI runs even when the application is unchanged.
download_deployed_bundle() {
  local destination="$1" function="$2" code expected_hash actual_hash
  shift 2
  code="$(aws lambda get-function --function-name "$function" \
    --query '{hash:Configuration.CodeSha256,url:Code.Location}' --output json)"
  expected_hash="$(jq -er .hash <<< "$code")"
  for function in "$@"; do
    [[ "$(aws lambda get-function-configuration --function-name "$function" --query CodeSha256 --output text)" == "$expected_hash" ]]
  done
  curl -fsS --retry 3 --output "$destination" "$(jq -er .url <<< "$code")"
  actual_hash="$(openssl dgst -sha256 -binary "$destination" | openssl base64 -A)"
  [[ "$actual_hash" == "$expected_hash" ]]
}
download_deployed_bundle artifacts/dynamodb-lambda.zip "$active_api" "$active_cleanup"

# Identify the dedicated network and reject ENIs from unrelated workloads.
vpc="$(aws ec2 describe-vpcs --filters "Name=tag:Name,Values=$prefix" --output json |
  jq -er '.Vpcs | select(length <= 1) | .[0].VpcId // ""')"
if [[ -n "$vpc" ]]; then
  nat="$(aws ec2 describe-nat-gateways --filter "Name=vpc-id,Values=$vpc" "Name=state,Values=available,pending,deleting" |
    jq -er --arg name "$prefix-nat" '
      .NatGateways | select(length <= 1 and all(.Tags | any(.Key == "Name" and .Value == $name))) |
      .[0].NatGatewayId // ""
    ')"
  aws ec2 describe-network-interfaces --filters "Name=vpc-id,Values=$vpc" |
    jq -e --arg prefix "$prefix" --arg nat "$nat" '
      .NetworkInterfaces | all(
        (.InterfaceType == "lambda" and
          (.Description | IN(
            "AWS Lambda VPC ENI-" + $prefix + "-api",
            "AWS Lambda VPC ENI-" + $prefix + "-media-cleanup",
            "AWS Lambda VPC ENI-" + $prefix + "-migrate",
            "AWS Lambda VPC ENI-" + $prefix + "-dynamo-import")) and
          ([.Groups[].GroupName] == [$prefix + "-lambda"]))
        or (.Description == "RDSNetworkInterface" and
          ([.Groups[].GroupName] == [$prefix + "-database"]))
        or (.InterfaceType == "nat_gateway" and $nat != "" and
          .Description == ("Interface for NAT Gateway " + $nat))
      )
    ' >/dev/null
  aws lambda list-functions |
    jq -e --arg vpc "$vpc" --arg prefix "$prefix" '
      [.Functions[] | select(.VpcConfig.VpcId == $vpc)] | all(.FunctionName | IN(
        $prefix + "-api", $prefix + "-media-cleanup", $prefix + "-migrate", $prefix + "-dynamo-import"))
    ' >/dev/null
  aws ec2 describe-vpc-endpoints --filters "Name=vpc-id,Values=$vpc" |
    jq -e '.VpcEndpoints | length == 0' >/dev/null
fi

db_details="$(aws rds describe-db-instances |
  jq -c --arg db "$db" '[.DBInstances[] | select(.DBInstanceIdentifier == $db)] | .[0] // null')"
if [[ "$db_details" != null ]]; then
  jq -e --arg vpc "$vpc" '.DBSubnetGroup.VpcId == $vpc and .DBInstanceStatus == "available" and .StorageEncrypted' \
    <<< "$db_details" >/dev/null
fi

existing="$(aws rds describe-db-snapshots --snapshot-type manual |
  jq -c --arg name "$snapshot" '[.DBSnapshots[] | select(.DBSnapshotIdentifier == $name)] | .[0] // null')"
if [[ "$existing" == null ]]; then
  [[ "$db_details" != null ]]
  aws rds create-db-snapshot --db-instance-identifier "$db" --db-snapshot-identifier "$snapshot" \
    --tags Key=Project,Value=pixelpushr Key=Purpose,Value=legacy-retirement >/dev/null
fi
aws rds wait db-snapshot-available --db-snapshot-identifier "$snapshot"
aws rds describe-db-snapshots --db-snapshot-identifier "$snapshot" |
  jq -e --arg db "$db" --arg id "$(jq -r '.DbiResourceId // ""' <<< "$db_details")" '
    .DBSnapshots | length == 1 and all(
      .DBInstanceIdentifier == $db and ($id == "" or .DbiResourceId == $id) and
      .Status == "available" and .Encrypted and
      (.TagList | any(.Key == "Purpose" and .Value == "legacy-retirement"))
    )
  ' >/dev/null

if [[ "$db_details" != null ]]; then
  download_deployed_bundle artifacts/lambda.zip "$prefix-api" \
    "$prefix-media-cleanup" "$prefix-migrate" "$prefix-dynamo-import"
  preparation_plan="$RUNNER_TEMP/retirement-preparation.tfplan"
  terraform -chdir=tf plan -input=false -lock-timeout=5m \
    -var=database_phase=dynamodb -var=allow_legacy_retirement=true \
    -out="$preparation_plan"
  terraform -chdir=tf show -json "$preparation_plan" |
    jq -e --argjson preparing true -f scripts/check-legacy-retirement-plan.jq
  terraform -chdir=tf apply -input=false -lock-timeout=5m "$preparation_plan"
fi

{
  echo "RETIREMENT_DB=$db"
  echo "RETIREMENT_VPC=$vpc"
  echo "RETIREMENT_NAT=${nat:-}"
  echo "RETIREMENT_SNAPSHOT=$snapshot"
  if [[ -n "${nat:-}" ]]; then
    allocation="$(aws ec2 describe-nat-gateways --nat-gateway-ids "$nat" |
      jq -er '.NatGateways[0].NatGatewayAddresses | select(length == 1) | .[0].AllocationId')"
    echo "RETIREMENT_ALLOCATION=$allocation"
  fi
} >> "$GITHUB_ENV"
