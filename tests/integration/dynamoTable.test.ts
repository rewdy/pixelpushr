import { expect, test } from "bun:test";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { ensureDynamoTable } from "../../apps/api/src/dynamo/table";
import { withDynamoTable } from "../helpers/dynamoTable";

test("creates isolated DynamoDB tables and preserves data on reinitialization", async () => {
  await withDynamoTable(async (first) => {
    const key = { pk: "WORKSPACE", sk: "IDENTITY" };
    await first.document.send(
      new PutCommand({ TableName: first.tableName, Item: key }),
    );
    await ensureDynamoTable(first);

    await withDynamoTable(async (second) => {
      const read = (tableName: string) =>
        first.document.send(
          new GetCommand({
            TableName: tableName,
            Key: key,
            ConsistentRead: true,
          }),
        );
      expect((await read(first.tableName)).Item).toEqual(key);
      expect((await read(second.tableName)).Item).toBeUndefined();
    });
  });
});
