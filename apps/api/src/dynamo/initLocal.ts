import { createDynamo } from "./client";
import { readDynamoConfig } from "./config";
import { ensureDynamoTable } from "./table";

const config = readDynamoConfig(process.env);
if (!config.DYNAMODB_ENDPOINT)
  throw new Error("Local table initialization requires DYNAMODB_ENDPOINT");

const dynamo = createDynamo(config);
try {
  await ensureDynamoTable(dynamo);
  console.log("DynamoDB table is ready");
} finally {
  dynamo.close();
}
