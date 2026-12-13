import { z } from "zod";

const schema = z.object({
  DYNAMODB_TABLE_NAME: z.string().regex(/^[\w.-]{3,255}$/),
  DYNAMODB_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  AWS_REGION: z.string().min(1).default("us-east-1"),
});

/** Validates the DynamoDB table and connection settings. */
export const readDynamoConfig = (source: NodeJS.ProcessEnv) =>
  schema.parse(source);

export type DynamoConfig = ReturnType<typeof readDynamoConfig>;
