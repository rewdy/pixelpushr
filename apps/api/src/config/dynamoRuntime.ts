import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { createDynamoSessions } from "../auth/dynamoSessions";
import { createLocalAccountAuth } from "../auth/localAuth";
import { registerAuthRoutes } from "../auth/routes";
import { registerPlayerRoutes } from "../displays/playerRoutes";
import { cleanupDynamoMedia } from "../dynamo/cleanup";
import { createDynamo } from "../dynamo/client";
import { readDynamoConfig } from "../dynamo/config";
import { createDynamoContent } from "../dynamo/content";
import { registerDynamoDisplayRoutes } from "../dynamo/displayRoutes";
import { createDynamoIdentity } from "../dynamo/identity";
import { registerDynamoMediaRoutes } from "../dynamo/mediaRoutes";
import { createDynamoPlayer } from "../dynamo/player";
import { createDynamoPlaylists } from "../dynamo/playlists";
import { createDynamoSessionStore } from "../dynamo/sessions";
import { createHttpApp, registerLocalMedia } from "../http/app";
import { registerPlaylistRoutes } from "../playlists/routes";
import { readCommonConfig } from "./env";
import { createRuntimeServices } from "./services";

/** Creates the DynamoDB-only application and cleanup entry point. */
export const createDynamoRuntime = (source: NodeJS.ProcessEnv) => {
  const config = readCommonConfig(source);
  const database = readDynamoConfig(source);
  if (config.APP_ENV === "production" && database.DYNAMODB_ENDPOINT)
    throw new Error("DYNAMODB_ENDPOINT is reserved for local development");
  const table = createDynamo(database);
  const identity = createDynamoIdentity(table);
  const content = createDynamoContent(table);
  const { auth, storage, mailer } = createRuntimeServices(config, (secret) =>
    createLocalAccountAuth(identity, secret),
  );
  const player = createDynamoPlayer(table, content, identity, storage);
  const app = createHttpApp(async () => {
    await table.document.send(
      new GetCommand({
        TableName: table.tableName,
        Key: { pk: "WORKSPACE", sk: "IDENTITY" },
        ProjectionExpression: "pk",
      }),
    );
  }, config.MAINTENANCE_MODE === "on");

  registerAuthRoutes(app, {
    auth,
    mailer,
    publicWebUrl: config.PUBLIC_WEB_URL,
    initialOwnerEmail: config.INITIAL_OWNER_EMAIL,
    repository: identity,
    sessions: createDynamoSessions(
      createDynamoSessionStore(table),
      identity,
      auth,
      config.SESSION_ENCRYPTION_KEY,
    ),
  });
  registerDynamoMediaRoutes(app, {
    storage,
    content,
    maxImageBytes: config.MAX_IMAGE_MB * 1024 * 1024,
    maxVideoBytes: config.MAX_VIDEO_MB * 1024 * 1024,
  });
  registerPlaylistRoutes(app, {
    storage,
    repository: createDynamoPlaylists(content),
  });
  registerDynamoDisplayRoutes(app, {
    player,
    identity,
    content,
    publicWebUrl: config.PUBLIC_WEB_URL,
  });
  registerPlayerRoutes(app, player);
  registerLocalMedia(app, storage);
  return {
    app,
    port: config.PORT,
    close: table.close,
    async cleanup() {
      if (config.MAINTENANCE_MODE === "on") return { skipped: true };
      const workspace = await identity.workspace();
      return workspace
        ? cleanupDynamoMedia(content, storage, workspace.id)
        : { removedCandidates: 0, removedObjects: 0 };
    },
  };
};
