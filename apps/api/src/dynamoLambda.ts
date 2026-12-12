import { handle } from "hono/aws-lambda";
import { createDynamoRuntime } from "./config/dynamoRuntime";
import { sessionKeyFromEnvironment } from "./config/sessionSecret";

const runtime = createDynamoRuntime({
  ...process.env,
  SESSION_ENCRYPTION_KEY: await sessionKeyFromEnvironment(process.env),
});

export const handler = handle(runtime.app);
