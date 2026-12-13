import { randomUUID } from "node:crypto";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { Dynamo } from "./client";

export type SessionRecord = {
  digest: string;
  userId: string;
  expiresAt: number;
  providerCredentials?: string;
};

export const sessionKey = (digest: string) => ({
  pk: `SESSION#${digest}`,
  sk: "META",
});

/** Stores opaque sessions and serializes refresh without holding a database transaction. */
export const createDynamoSessionStore = ({ document, tableName }: Dynamo) => {
  const changeLease = async (send: () => Promise<unknown>) => {
    try {
      await send();
      return true;
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false;
      throw error;
    }
  };
  const leaseCondition = (digest: string, lease: string) => ({
    TableName: tableName,
    Key: sessionKey(digest),
    ConditionExpression: "refreshLease = :lease",
    ExpressionAttributeValues: { ":lease": lease },
  });
  return {
    async save(session: SessionRecord, priorDigest?: string) {
      await document.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: tableName,
                Item: {
                  ...sessionKey(session.digest),
                  ...session,
                  ttl: Math.ceil(session.expiresAt / 1000),
                },
                ConditionExpression: "attribute_not_exists(pk)",
              },
            },
            ...(priorDigest && priorDigest !== session.digest
              ? [
                  {
                    Delete: {
                      TableName: tableName,
                      Key: sessionKey(priorDigest),
                    },
                  },
                ]
              : []),
          ],
        }),
      );
    },
    async read(digest: string) {
      const { Item } = await document.send(
        new GetCommand({
          TableName: tableName,
          Key: sessionKey(digest),
          ConsistentRead: true,
        }),
      );
      return Item as SessionRecord | undefined;
    },
    async claimRefresh(
      digest: string,
      expectedCredentials: string,
      now: number,
    ) {
      const lease = randomUUID();
      const acquired = await changeLease(() =>
        document.send(
          new UpdateCommand({
            TableName: tableName,
            Key: sessionKey(digest),
            ConditionExpression:
              "expiresAt > :now AND providerCredentials = :credentials AND (attribute_not_exists(leaseUntil) OR leaseUntil <= :now)",
            UpdateExpression: "SET refreshLease = :lease, leaseUntil = :until",
            ExpressionAttributeValues: {
              ":now": now,
              ":credentials": expectedCredentials,
              ":lease": lease,
              ":until": now + 15_000,
            },
          }),
        ),
      );
      return acquired ? lease : undefined;
    },
    finishRefresh(
      digest: string,
      lease: string,
      credentials: string,
      now: number,
    ) {
      return changeLease(() =>
        document.send(
          new UpdateCommand({
            ...leaseCondition(digest, lease),
            ConditionExpression:
              "refreshLease = :lease AND leaseUntil > :now AND expiresAt > :now",
            UpdateExpression:
              "SET providerCredentials = :credentials REMOVE refreshLease, leaseUntil",
            ExpressionAttributeValues: {
              ":lease": lease,
              ":now": now,
              ":credentials": credentials,
            },
          }),
        ),
      );
    },
    releaseRefresh(digest: string, lease: string) {
      return changeLease(() =>
        document.send(
          new UpdateCommand({
            ...leaseCondition(digest, lease),
            UpdateExpression: "REMOVE refreshLease, leaseUntil",
          }),
        ),
      );
    },
    endRefresh(digest: string, lease: string, now: number) {
      return changeLease(() =>
        document.send(
          new DeleteCommand({
            ...leaseCondition(digest, lease),
            ConditionExpression: "refreshLease = :lease AND leaseUntil > :now",
            ExpressionAttributeValues: { ":lease": lease, ":now": now },
          }),
        ),
      );
    },
    async remove(digest: string) {
      const { Attributes } = await document.send(
        new DeleteCommand({
          TableName: tableName,
          Key: sessionKey(digest),
          ReturnValues: "ALL_OLD",
        }),
      );
      return Attributes as SessionRecord | undefined;
    },
  };
};
