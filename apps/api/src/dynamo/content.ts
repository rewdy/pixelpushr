import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { ApiError } from "../http/errors";
import type { Dynamo } from "./client";

type Key = { pk: string; sk: string };

export type Collection =
  | "assets"
  | "asset-tags"
  | "tags"
  | "replacements"
  | "retirements"
  | "playlists"
  | "playlist-items"
  | "displays"
  | "assignments"
  | "rules";

type Row = { id: string; displayId?: string; playlistId?: string };
export type Revision = {
  id?: string;
  versions: Partial<Record<Collection, string>>;
};
type Changes = Partial<Record<Collection, readonly Row[]>>;

type Write = NonNullable<TransactWriteCommandInput["TransactItems"]>[number];
type Batch = NonNullable<
  NonNullable<BatchWriteCommand["input"]["RequestItems"]>[string]
>;
type Generation = Key & {
  stageUntil?: number;
  partition: string;
  status: "staging" | "live" | "retired" | "deleting";
  collectAfter: number;
};

const stagingLifetime = 10 * 60_000;
const readRetention = 60 * 60_000;
const revisionKey = (org: string): Key => ({ pk: `ORG#${org}`, sk: "CONTENT" });
const partition = (org: string, name: string, version: string) =>
  `COLLECTION#${org}#${name}#${version}`;
const rowPrefix = (parent?: string) => (parent ? `ROW#${parent}#` : "ROW#");
const parentFor = (name: Collection, row: Row) => {
  if (name === "assignments") return row.displayId;
  if (name === "playlist-items") return row.playlistId;
};
const generationKey = (org: string, name: string, version: string): Key => ({
  pk: `ORG#${org}`,
  sk: `GENERATION#${name}#${version}`,
});

export class ContentConflict extends ApiError {
  constructor() {
    super(409, "conflict", "Content changed. Reload and try again.");
  }
}
/** Stores versioned workspace content and publishes staged edits atomically. */
export const createDynamoContent = ({ document, tableName }: Dynamo) => {
  const query = async function* (pk: string, prefix: string) {
    let cursor: Record<string, unknown> | undefined;
    do {
      const page = await document.send(
        new QueryCommand({
          TableName: tableName,
          ConsistentRead: true,
          KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
          ExpressionAttributeValues: { ":pk": pk, ":prefix": prefix },
          ExclusiveStartKey: cursor,
        }),
      );
      yield* page.Items ?? [];
      cursor = page.LastEvaluatedKey;
    } while (cursor);
  };
  const batch = async (operations: Batch) => {
    for (let start = 0; start < operations.length; ) {
      let pending = operations.slice(start, start + 25);
      start += pending.length;
      for (let attempt = 0; pending.length; attempt++) {
        const response = await document.send(
          new BatchWriteCommand({ RequestItems: { [tableName]: pending } }),
        );
        pending = response.UnprocessedItems?.[tableName] ?? [];
        if (!pending.length) break;
        if (attempt >= 7)
          throw new Error("DynamoDB content batch did not finish");
        await setTimeout(Math.min(30 * 2 ** attempt, 1_000));
      }
    }
  };

  return {
    async revision(org: string): Promise<Revision> {
      const { Item } = await document.send(
        new GetCommand({
          TableName: tableName,
          Key: revisionKey(org),
          ConsistentRead: true,
        }),
      );
      return (Item?.value as Revision | undefined) ?? { versions: {} };
    },
    async read<T extends Row>(
      org: string,
      revision: Revision,
      name: Collection,
      parent?: string,
    ) {
      const version = revision.versions[name];
      const rows: T[] = [];
      if (!version) return rows;
      for await (const item of query(
        partition(org, name, version),
        rowPrefix(parent),
      ))
        rows.push(item.value as T);
      return rows;
    },
    async readIds<T extends Row>(
      org: string,
      revision: Revision,
      name: Exclude<Collection, "assignments" | "playlist-items">,
      ids: Iterable<string>,
    ) {
      const result = new Map<string, T>();
      const version = revision.versions[name];
      if (!version) return result;
      const pk = partition(org, name, version);
      const keys = [...new Set(ids)].map((id) => ({ pk, sk: `ROW#${id}` }));
      for (let offset = 0; offset < keys.length; offset += 100) {
        let pending: Record<string, unknown>[] = keys.slice(
          offset,
          offset + 100,
        );
        for (let attempt = 0; pending.length; attempt++) {
          const response = await document.send(
            new BatchGetCommand({
              RequestItems: {
                [tableName]: { Keys: pending, ConsistentRead: true },
              },
            }),
          );
          for (const item of response.Responses?.[tableName] ?? []) {
            const row = item.value as T;
            result.set(row.id, row);
          }
          pending = response.UnprocessedKeys?.[tableName]?.Keys ?? [];
          if (!pending.length) break;
          if (attempt >= 7)
            throw new Error("DynamoDB content reads did not finish");
          await setTimeout(Math.min(30 * 2 ** attempt, 1_000));
        }
      }
      return result;
    },
    async publish(
      org: string,
      previous: Revision,
      changes: Changes,
      clock = Date.now,
    ) {
      const id = randomUUID();
      const next: Revision = { id, versions: { ...previous.versions } };
      const publication: Write[] = [];

      for (const [name, rows] of Object.entries(changes) as [
        Collection,
        readonly Row[],
      ][]) {
        const pk = partition(org, name, id);
        const meta = generationKey(org, name, id);
        const operations = rows.map((value) => {
          const parent = parentFor(name, value);
          if ((name === "assignments" || name === "playlist-items") && !parent)
            throw new Error(`A ${name} row requires its parent ID`);
          const item = { pk, sk: `${rowPrefix(parent)}${value.id}`, value };
          // Add ample headroom for DynamoDB's attribute and encoding overhead.
          if (Buffer.byteLength(JSON.stringify(item)) > 256 * 1024)
            throw new Error("DynamoDB content row exceeds its storage budget");
          return { PutRequest: { Item: item } };
        });
        const deadline = clock() + stagingLifetime;
        await document.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...meta,
              partition: pk,
              status: "staging",
              stageUntil: deadline,
              collectAfter: deadline + readRetention,
            } satisfies Generation,
            ConditionExpression: "attribute_not_exists(pk)",
          }),
        );
        await batch(operations);
        publication.push({
          Update: {
            TableName: tableName,
            Key: meta,
            UpdateExpression:
              "SET #status = :live REMOVE collectAfter, stageUntil",
            ConditionExpression: "#status = :staging AND stageUntil > :now",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":live": "live",
              ":staging": "staging",
              ":now": clock(),
            },
          },
        });
        const old = previous.versions[name];
        if (old)
          publication.push({
            Update: {
              TableName: tableName,
              Key: generationKey(org, name, old),
              UpdateExpression:
                "SET #status = :retired, collectAfter = :deadline",
              ConditionExpression: "#status = :live",
              ExpressionAttributeNames: { "#status": "status" },
              ExpressionAttributeValues: {
                ":live": "live",
                ":retired": "retired",
                ":deadline": clock() + readRetention,
              },
            },
          });
        next.versions[name] = id;
        if (clock() >= deadline)
          throw new ApiError(
            409,
            "conflict",
            "The edit timed out. Reload and try again.",
          );
      }

      const now = clock();
      for (const { Update } of publication) {
        const values = Update?.ExpressionAttributeValues;
        if (values && ":now" in values) values[":now"] = now;
        if (values && ":deadline" in values)
          values[":deadline"] = now + readRetention;
      }
      publication.push({
        Put: {
          TableName: tableName,
          Item: { ...revisionKey(org), value: next },
          ConditionExpression: previous.id
            ? "#value.#id = :previous"
            : "attribute_not_exists(pk)",
          ...(previous.id && {
            ExpressionAttributeNames: { "#value": "value", "#id": "id" },
            ExpressionAttributeValues: { ":previous": previous.id },
          }),
        },
      });
      try {
        await document.send(
          new TransactWriteCommand({
            ClientRequestToken: id,
            TransactItems: publication,
          }),
        );
      } catch (error) {
        if (
          error instanceof TransactionCanceledException &&
          error.CancellationReasons?.some(
            ({ Code }) =>
              Code === "ConditionalCheckFailed" ||
              Code === "TransactionConflict",
          )
        )
          throw new ContentConflict();
        throw error;
      }
      return next;
    },
    async collect(org: string, now = Date.now()) {
      let removed = 0;
      for await (const attributes of query(`ORG#${org}`, "GENERATION#")) {
        const item = attributes as Generation;
        if (item.status !== "deleting") {
          if (item.status === "live" || item.collectAfter > now) continue;
          try {
            await document.send(
              new UpdateCommand({
                TableName: tableName,
                Key: { pk: item.pk, sk: item.sk },
                UpdateExpression: "SET #status = :deleting",
                ConditionExpression:
                  "#status = :previous AND collectAfter <= :now",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":deleting": "deleting",
                  ":previous": item.status,
                  ":now": now,
                },
              }),
            );
          } catch (error) {
            if (error instanceof ConditionalCheckFailedException) continue;
            throw error;
          }
        }
        let deletions: Batch = [];
        for await (const row of query(item.partition, "ROW#")) {
          deletions.push({
            DeleteRequest: { Key: { pk: row.pk, sk: row.sk } },
          });
          if (deletions.length === 25) {
            await batch(deletions);
            deletions = [];
          }
        }
        await batch(deletions);
        await document.send(
          new DeleteCommand({
            TableName: tableName,
            Key: { pk: item.pk, sk: item.sk },
          }),
        );
        removed++;
      }
      return removed;
    },
  };
};
