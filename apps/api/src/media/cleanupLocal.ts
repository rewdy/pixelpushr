import { cleanupExpiredSessions } from "../auth/sessionStorage";
import { createDynamoRuntime } from "../config/dynamoRuntime";
import { readConfig } from "../config/env";
import { createRuntime } from "../config/runtime";
import { cleanupMedia } from "./cleanup";

if (process.env.DYNAMODB_TABLE_NAME) {
  const runtime = createDynamoRuntime(process.env);
  try {
    console.info(await runtime.cleanup());
  } finally {
    runtime.close();
  }
} else if (process.env.MAINTENANCE_MODE !== "on") {
  const runtime = createRuntime(readConfig(process.env));
  try {
    await cleanupExpiredSessions(runtime.dependencies.db);
    const storage = runtime.dependencies.storage;
    if (!storage) throw new Error("Media storage is required for cleanup");
    console.info(await cleanupMedia(runtime.dependencies.db, storage));
  } finally {
    await runtime.close();
  }
}
