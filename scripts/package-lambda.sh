#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

bun run --filter '@pixelpushr/api' build
mkdir -p artifacts
cp apps/api/package.json apps/api/dist/package.json
cd apps/api/dist
zip -FS -q ../../../artifacts/dynamodb-lambda.zip dynamoLambda.js dynamoCleanupLambda.js package.json
