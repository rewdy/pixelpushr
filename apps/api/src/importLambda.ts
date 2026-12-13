import { databaseUrlFromEnvironment } from "./config/databaseSecret";
import { createDatabase } from "./db/client";
import { createDynamo } from "./dynamo/client";
import { readDynamoConfig } from "./dynamo/config";
import { createS3Storage } from "./media/storage";
import { importSnapshot } from "./migration/importSnapshot";
import { readPostgresSnapshot } from "./migration/postgresSnapshot";
import { verifyImportedManifests } from "./migration/verifyManifests";

/** Imports after the operator has stopped and drained PostgreSQL writes. */
export const handler = async (event: { sourceWritesDrained?: boolean }) => {
  if (
    process.env.MAINTENANCE_MODE !== "on" ||
    event.sourceWritesDrained !== true
  )
    throw new Error(
      "Import requires maintenance mode and confirmation that source writes have drained",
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
    const report = await importSnapshot(snapshot, dynamo);
    const at = new Date();
    const manifestsVerified = await verifyImportedManifests(
      source.db,
      dynamo,
      snapshot.screens,
      storage,
      at,
    );
    return { ...report, manifestsVerified, verifiedAt: at.toISOString() };
  } finally {
    dynamo.close();
    await source.close();
  }
};
