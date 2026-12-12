import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from "@aws-sdk/client-dynamodb";
import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { ApiError } from "../http/errors";
import type { Dynamo } from "./client";
import {
  emailKey,
  invitationKey,
  memberKey,
  normalizeEmail,
  pendingKey,
  subjectKey,
  tokenKey,
  userKey,
  workspaceKey,
} from "./identityKeys";

type Key = { pk: string; sk: string };
type User = {
  id: string;
  email: string;
  subject: string;
  name: string | null;
  localPasswordHash: string | null;
  createdAt: string;
};
type Workspace = {
  id: string;
  name: string;
  timezone: string;
  createdAt: string;
};
type Membership = {
  organizationId: string;
  userId: string;
  role: "owner" | "admin";
  createdAt: string;
};
type Invitation = {
  id: string;
  organizationId: string;
  email: string;
  tokenHash: string;
  status: "pending" | "accepted" | "expired";
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
};
type Write = NonNullable<TransactWriteCommandInput["TransactItems"]>[number];

const isConditionalConflict = (error: unknown) =>
  error instanceof TransactionCanceledException &&
  error.CancellationReasons?.some(
    ({ Code }) => Code === "ConditionalCheckFailed",
  );

/** Persists workspace accounts and invitation transitions using strongly consistent keys. */
export const createDynamoIdentity = ({ document, tableName }: Dynamo) => {
  const read = async <T>(Key: Key) =>
    (
      await document.send(
        new GetCommand({ TableName: tableName, Key, ConsistentRead: true }),
      )
    ).Item?.value as T | undefined;
  const list = async <T>(pk: string, prefix: string) => {
    const values: T[] = [];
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
      for (const item of page.Items ?? []) values.push(item.value as T);
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    return values;
  };
  const insert = (Key: Key, value: unknown): Write => ({
    Put: {
      TableName: tableName,
      Item: { ...Key, value },
      ConditionExpression: "attribute_not_exists(pk)",
    },
  });
  const write = async (TransactItems: Write[]) => {
    const ClientRequestToken = randomUUID();
    for (let attempt = 0; ; attempt++) {
      try {
        return await document.send(
          new TransactWriteCommand({ TransactItems, ClientRequestToken }),
        );
      } catch (error) {
        const busy =
          error instanceof TransactionCanceledException &&
          error.CancellationReasons?.some(
            ({ Code }) => Code === "TransactionConflict",
          );
        if (!busy || attempt >= 3) throw error;
        await setTimeout(25 * (attempt + 1));
      }
    }
  };
  const userByClaim = async (Key: Key) => {
    const id = await read<string>(Key);
    return id ? read<User>(userKey(id)) : undefined;
  };
  const byToken = async (hash: string) => {
    const target = await read<Key>(tokenKey(hash));
    return target ? read<Invitation>(target) : undefined;
  };
  const pending = async (org: string, email: string, now: Date) => {
    const claim = await read<{ id: string; expiresAt: string }>(
      pendingKey(org, normalizeEmail(email)),
    );
    if (claim && claim.expiresAt > now.toISOString()) {
      const invitation = await read<Invitation>(invitationKey(org, claim.id));
      if (invitation?.status === "pending") return invitation;
    }
    // Legacy data may have more than one pending invite for the same email.
    return (await list<Invitation>(`ORG#${org}`, "INVITE#")).find(
      (invitation) =>
        invitation.email === normalizeEmail(email) &&
        invitation.status === "pending" &&
        invitation.expiresAt > now.toISOString(),
    );
  };
  const changeInvitation = (
    invitation: Invitation,
    value: Invitation | null,
    now: string,
  ): Write => {
    const condition = {
      TableName: tableName,
      Key: invitationKey(invitation.organizationId, invitation.id),
      ConditionExpression:
        "#value.#status = :pending AND #value.expiresAt > :now",
      ExpressionAttributeNames: { "#value": "value", "#status": "status" },
      ExpressionAttributeValues: { ":pending": "pending", ":now": now },
    };
    if (!value) return { Delete: condition };
    return {
      Update: {
        ...condition,
        UpdateExpression: "SET #value = :updated",
        ExpressionAttributeValues: {
          ...condition.ExpressionAttributeValues,
          ":updated": value,
        },
      },
    };
  };

  return {
    workspace: () => read<Workspace>(workspaceKey),
    async updateWorkspace(
      id: string,
      input: Pick<Workspace, "name" | "timezone">,
    ) {
      try {
        const { Attributes } = await document.send(
          new UpdateCommand({
            TableName: tableName,
            Key: workspaceKey,
            ConditionExpression: "#value.#id = :id",
            UpdateExpression:
              "SET #value.#name = :name, #value.#timezone = :timezone",
            ExpressionAttributeNames: {
              "#value": "value",
              "#id": "id",
              "#name": "name",
              "#timezone": "timezone",
            },
            ExpressionAttributeValues: {
              ":id": id,
              ":name": input.name,
              ":timezone": input.timezone,
            },
            ReturnValues: "ALL_NEW",
          }),
        );
        return Attributes?.value as Workspace;
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error;
        throw new ApiError(404, "not_found", "Organization not found");
      }
    },
    userById: (id: string) => read<User>(userKey(id)),
    userByEmail: (email: string) => userByClaim(emailKey(email)),
    userBySubject: (subject: string) => userByClaim(subjectKey(subject)),
    async createUser(input: {
      subject: string;
      email: string;
      localPasswordHash?: string;
    }) {
      const user: User = {
        id: randomUUID(),
        subject: input.subject,
        email: normalizeEmail(input.email),
        name: null,
        localPasswordHash: input.localPasswordHash ?? null,
        createdAt: new Date().toISOString(),
      };
      try {
        await write([
          insert(userKey(user.id), user),
          insert(emailKey(user.email), user.id),
          insert(subjectKey(user.subject), user.id),
        ]);
        return user;
      } catch (error) {
        if (!isConditionalConflict(error)) throw error;
        const existing = await userByClaim(subjectKey(user.subject));
        if (existing?.email === user.email && !input.localPasswordHash)
          return existing;
        throw new ApiError(409, "conflict", "Account already exists");
      }
    },
    async bootstrap(
      input: Pick<Workspace, "name" | "timezone">,
      userId: string,
    ) {
      const workspace: Workspace = {
        ...input,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
      };
      try {
        await write([
          insert(workspaceKey, workspace),
          insert(memberKey(workspace.id, userId), {
            organizationId: workspace.id,
            userId,
            role: "owner",
            createdAt: workspace.createdAt,
          } satisfies Membership),
          {
            ConditionCheck: {
              TableName: tableName,
              Key: userKey(userId),
              ConditionExpression: "attribute_exists(pk)",
            },
          },
        ]);
      } catch (error) {
        if (!isConditionalConflict(error)) throw error;
        if (!(await read<Workspace>(workspaceKey))) throw error;
        throw new ApiError(
          409,
          "conflict",
          "Organization setup is already complete",
        );
      }
      return workspace;
    },
    membership: (org: string, id: string) =>
      read<Membership>(memberKey(org, id)),
    members: (org: string) => list<Membership>(`ORG#${org}`, "MEMBER#"),
    invitations: (org: string) => list<Invitation>(`ORG#${org}`, "INVITE#"),
    invitationByToken: byToken,
    pendingInvitation: pending,
    async createInvitation(
      input: Pick<
        Invitation,
        "organizationId" | "email" | "tokenHash" | "expiresAt"
      >,
      now = new Date(),
    ) {
      const invitation: Invitation = {
        ...input,
        email: normalizeEmail(input.email),
        id: randomUUID(),
        createdAt: now.toISOString(),
        status: "pending",
        acceptedAt: null,
      };
      const org = invitation.organizationId;
      if (await pending(org, invitation.email, now))
        throw new ApiError(
          409,
          "conflict",
          "A pending invitation already exists for this email",
        );
      const target = invitationKey(org, invitation.id);
      const existingUser = await userByClaim(emailKey(invitation.email));
      const checkMembership: Write[] = existingUser
        ? [
            {
              ConditionCheck: {
                TableName: tableName,
                Key: memberKey(org, existingUser.id),
                ConditionExpression: "attribute_not_exists(pk)",
              },
            },
          ]
        : [];
      try {
        await write([
          ...checkMembership,
          {
            Put: {
              TableName: tableName,
              Item: {
                ...pendingKey(org, invitation.email),
                value: { id: invitation.id, expiresAt: invitation.expiresAt },
              },
              ConditionExpression:
                "attribute_not_exists(pk) OR #value.expiresAt <= :now",
              ExpressionAttributeNames: { "#value": "value" },
              ExpressionAttributeValues: { ":now": now.toISOString() },
            },
          },
          insert(target, invitation),
          insert(tokenKey(invitation.tokenHash), target),
        ]);
      } catch (error) {
        if (!isConditionalConflict(error)) throw error;
        if (
          existingUser &&
          (await read<Membership>(memberKey(org, existingUser.id)))
        )
          throw new ApiError(
            409,
            "conflict",
            "This user is already an administrator",
          );
        throw new ApiError(
          409,
          "conflict",
          "A pending invitation already exists for this email",
        );
      }
      return invitation;
    },
    async revokeInvitation(org: string, id: string, now = new Date()) {
      const invitation = await read<Invitation>(invitationKey(org, id));
      if (
        invitation?.status !== "pending" ||
        invitation.expiresAt <= now.toISOString()
      )
        return false;
      const claim = await read<{ id: string }>(
        pendingKey(org, invitation.email),
      );
      const removeClaim: Write[] =
        claim?.id === id
          ? [
              {
                Delete: {
                  TableName: tableName,
                  Key: pendingKey(org, invitation.email),
                  ConditionExpression: "#value.#id = :id",
                  ExpressionAttributeNames: { "#value": "value", "#id": "id" },
                  ExpressionAttributeValues: { ":id": id },
                },
              },
            ]
          : [];
      try {
        await write([
          changeInvitation(invitation, null, now.toISOString()),
          {
            Delete: {
              TableName: tableName,
              Key: tokenKey(invitation.tokenHash),
            },
          },
          ...removeClaim,
        ]);
        return true;
      } catch (error) {
        if (!isConditionalConflict(error)) throw error;
        return false;
      }
    },
    async acceptInvitation(
      hash: string,
      userId: string,
      email: string,
      now = new Date(),
    ) {
      const invitation = await byToken(hash);
      if (!invitation) return "not_found";
      if (invitation.status !== "pending") return invitation.status;
      const acceptedAt = now.toISOString();
      if (invitation.expiresAt <= acceptedAt) return "expired";
      if (normalizeEmail(email) !== invitation.email) return "wrong_account";
      try {
        await write([
          changeInvitation(
            invitation,
            { ...invitation, status: "accepted", acceptedAt },
            acceptedAt,
          ),
          insert(memberKey(invitation.organizationId, userId), {
            organizationId: invitation.organizationId,
            userId,
            role: "admin",
            createdAt: acceptedAt,
          } satisfies Membership),
        ]);
        return "accepted_now";
      } catch (error) {
        if (!isConditionalConflict(error)) throw error;
        const current = await byToken(hash);
        if (!current) return "not_found";
        if (current.status !== "pending") return current.status;
        return "already_member";
      }
    },
  };
};

export type IdentityRepository = ReturnType<typeof createDynamoIdentity>;
