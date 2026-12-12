import { randomUUID } from "node:crypto";
import { DeleteTableCommand } from "@aws-sdk/client-dynamodb";
import { createDynamo } from "../../apps/api/src/dynamo/client";
import { readDynamoConfig } from "../../apps/api/src/dynamo/config";
import { ensureDynamoTable } from "../../apps/api/src/dynamo/table";
import { testDynamoEndpoint } from "../config";

/** Runs the test with an empty isolated table and deletes it on exit. */
export const withDynamoTable = async (
  run: (dynamo: ReturnType<typeof createDynamo>) => Promise<void>,
) => {
  const dynamo = createDynamo(
    readDynamoConfig({
      DYNAMODB_TABLE_NAME: `pixelpushr-test-${randomUUID()}`,
      DYNAMODB_ENDPOINT: testDynamoEndpoint,
    }),
  );
  try {
    await ensureDynamoTable(dynamo);
    try {
      await run(dynamo);
    } finally {
      await dynamo.client.send(
        new DeleteTableCommand({ TableName: dynamo.tableName }),
      );
    }
  } finally {
    dynamo.close();
  }
};
