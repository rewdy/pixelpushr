import { createDynamoRuntime } from "./config/dynamoRuntime";
import { sessionKeyFromEnvironment } from "./config/sessionSecret";

/** Runs scheduled DynamoDB media cleanup. */
export const handler = async () => {
  const runtime = createDynamoRuntime({
    ...process.env,
    SESSION_ENCRYPTION_KEY: await sessionKeyFromEnvironment(process.env),
  });
  try {
    return await runtime.cleanup();
  } finally {
    runtime.close();
  }
};
