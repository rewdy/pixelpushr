import { databaseUrlFromEnvironment } from "./config/databaseSecret";
import { createDatabase } from "./db/client";
import { createDynamo } from "./dynamo/client";
import { readDynamoConfig } from "./dynamo/config";
import { importSnapshot } from "./migration/importSnapshot";
import { readPostgresSnapshot } from "./migration/postgresSnapshot";

/** Imports after the operator has stopped and drained PostgreSQL writes. */
export const handler = async (event: { sourceWritesDrained?: boolean }) => {
  if (
    process.env.MAINTENANCE_MODE !== "on" ||
    event.sourceWritesDrained !== true
  )
    throw new Error(
      "Import requires maintenance mode and confirmation that source writes have drained",
    );
  const dynamo = createDynamo(readDynamoConfig(process.env));
  const source = createDatabase(await databaseUrlFromEnvironment(process.env));
  try {
    return await importSnapshot(await readPostgresSnapshot(source.db), dynamo);
  } finally {
    dynamo.close();
    await source.close();
  }
};
