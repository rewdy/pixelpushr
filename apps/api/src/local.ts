import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { createDynamoRuntime } from "./config/dynamoRuntime";
import { readConfig } from "./config/env";
import { createRuntime } from "./config/runtime";

if (process.env.DYNAMODB_TABLE_NAME) {
  const runtime = createDynamoRuntime(process.env);
  serve({ fetch: runtime.app.fetch, port: runtime.port });
} else {
  const config = readConfig(process.env);
  const runtime = createRuntime(config);
  serve({ fetch: createApp(runtime.dependencies).fetch, port: config.PORT });
}
