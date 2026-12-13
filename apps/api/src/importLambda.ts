import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { databaseUrlFromEnvironment } from "./config/databaseSecret";
import { createDatabase } from "./db/client";
import { createDynamo } from "./dynamo/client";
import { readDynamoConfig } from "./dynamo/config";
import { createS3Storage } from "./media/storage";
import { importSnapshot } from "./migration/importSnapshot";
import { readPostgresSnapshot } from "./migration/postgresSnapshot";
import { verifyImportedManifests } from "./migration/verifyManifests";

/** Imports after the operator has stopped and drained PostgreSQL writes. */
export const handler = async (event: {
  sourceWritesDrained?: boolean;
  verifyPublic?: boolean;
}) => {
  const expectedPhase = event.verifyPublic === true ? "dynamodb" : "stage";
  if (
    process.env.DATABASE_PHASE !== expectedPhase ||
    process.env.CUTOVER_MAINTENANCE !== "on" ||
    (expectedPhase === "stage" && event.sourceWritesDrained !== true)
  )
    throw new Error(
      "This operation requires the corresponding database phase in maintenance",
    );
  const { MEDIA_BUCKET: bucket, MEDIA_PUBLIC_URL: publicBaseUrl } = process.env;
  if (!bucket || !publicBaseUrl)
    throw new Error("Missing media delivery configuration");
  const config = readDynamoConfig(process.env);
  const storage = createS3Storage({
    region: config.AWS_REGION,
    bucket,
    publicBaseUrl,
  });
  const dynamo = createDynamo(config);
  const source = createDatabase(await databaseUrlFromEnvironment(process.env));
  try {
    const snapshot = await readPostgresSnapshot(source.db);
    const at = new Date();
    if (event.verifyPublic === true) {
      if (!process.env.PUBLIC_WEB_URL)
        throw new Error("Missing public web URL");
      const manifestsVerified = await verifyImportedManifests(
        source.db,
        dynamo,
        snapshot.screens,
        storage,
        at,
        process.env.PUBLIC_WEB_URL,
      );
      return { manifestsVerified, verifiedAt: at.toISOString() };
    }

    const report = await importSnapshot(snapshot, dynamo);
    const manifestsVerified = await verifyImportedManifests(
      source.db,
      dynamo,
      snapshot.screens,
      storage,
      at,
    );
    const verified = {
      ...report,
      manifestsVerified,
      verifiedAt: at.toISOString(),
    };
    await dynamo.document.send(
      new PutCommand({
        TableName: dynamo.tableName,
        Item: { pk: "MIGRATION", sk: "VERIFIED", ...verified },
      }),
    );
    return verified;
  } finally {
    dynamo.close();
    await source.close();
  }
};
