import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { DynamoConfig } from "./config";

/** Creates a DynamoDB connection, using emulator credentials for custom endpoints. */
export const createDynamo = (config: DynamoConfig) => {
  const client = new DynamoDBClient({
    region: config.AWS_REGION,
    endpoint: config.DYNAMODB_ENDPOINT,
    credentials: config.DYNAMODB_ENDPOINT
      ? { accessKeyId: "local", secretAccessKey: "local" }
      : undefined,
  });
  return {
    client,
    document: DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    }),
    tableName: config.DYNAMODB_TABLE_NAME,
    close: () => client.destroy(),
  };
};

export type Dynamo = ReturnType<typeof createDynamo>;
