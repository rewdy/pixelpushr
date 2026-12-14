#!/usr/bin/env bash
set -euo pipefail

bash scripts/check-database-routing.sh dynamodb
aws rds describe-db-instances |
  jq -e --arg db "$RETIREMENT_DB" 'all(.DBInstances[]; .DBInstanceIdentifier != $db)' >/dev/null
aws rds describe-db-snapshots --db-snapshot-identifier "$RETIREMENT_SNAPSHOT" |
  jq -e '.DBSnapshots | length == 1 and all(.Status == "available" and .Encrypted)' >/dev/null
if [[ -n "$RETIREMENT_VPC" ]]; then
  aws ec2 describe-vpcs --filters "Name=vpc-id,Values=$RETIREMENT_VPC" |
    jq -e '.Vpcs | length == 0' >/dev/null
fi
if [[ -n "$RETIREMENT_NAT" ]]; then
  aws ec2 describe-nat-gateways --filter "Name=nat-gateway-id,Values=$RETIREMENT_NAT" |
    jq -e '.NatGateways | all(.State == "deleted")' >/dev/null
fi
if [[ -n "${RETIREMENT_ALLOCATION:-}" ]]; then
  aws ec2 describe-addresses --filters "Name=allocation-id,Values=$RETIREMENT_ALLOCATION" |
    jq -e '.Addresses | length == 0' >/dev/null
fi
terraform -chdir=tf output -json |
  jq -e '.database_phase.value == "retired" and .using_dynamodb.value == true and .maintenance_mode.value == false'

{
  echo "### Legacy infrastructure retired"
  echo
  echo "The PostgreSQL instance, dedicated network, NAT and public IPv4 allocation were removed."
  printf 'The encrypted RDS snapshot `%s` is available and retained.\n' "$RETIREMENT_SNAPSHOT"
  echo "The production API and scheduled cleanup continue to use DynamoDB."
} >> "$GITHUB_STEP_SUMMARY"
