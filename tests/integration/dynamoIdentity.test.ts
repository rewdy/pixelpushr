import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createDynamoSessions } from "../../apps/api/src/auth/dynamoSessions";
import { createLocalAccountAuth } from "../../apps/api/src/auth/localAuth";
import { registerAuthRoutes } from "../../apps/api/src/auth/routes";
import { createDynamoIdentity } from "../../apps/api/src/dynamo/identity";
import { createDynamoSessionStore } from "../../apps/api/src/dynamo/sessions";
import { handleError } from "../../apps/api/src/http/errors";
import {
  browserRequest,
  loginCookie,
  webOrigin,
} from "../fixtures/authRequests";
import { withDynamoTable } from "../helpers/dynamoTable";

test("claims normalized email and subject and creates one owner under contention", async () => {
  await withDynamoTable(async (table) => {
    const identity = createDynamoIdentity(table);
    const owner = await identity.createUser({
      email: "  Owner@Example.com  ",
      subject: "owner",
    });
    expect(await identity.userByEmail("OWNER@example.com")).toEqual(owner);
    expect(await identity.userBySubject("owner")).toEqual(owner);
    await expect(
      identity.createUser({ email: owner.email, subject: "other" }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      identity.createUser({
        email: "another@example.com",
        subject: owner.subject,
      }),
    ).rejects.toMatchObject({ status: 409 });
    const competingOwner = await identity.createUser({
      email: "other@example.com",
      subject: "other",
    });
    const attempts = await Promise.allSettled(
      [owner, competingOwner].map(({ id }) =>
        identity.bootstrap({ name: "Display", timezone: "UTC" }, id),
      ),
    );
    expect(
      attempts.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    const workspace = await identity.workspace();
    expect(workspace).toBeDefined();
    const members = await identity.members(workspace?.id ?? "");
    expect(members).toHaveLength(1);
    expect(members[0]?.role).toBe("owner");
  });
});

test("expires and revokes invitations and accepts a token once", async () => {
  await withDynamoTable(async (table) => {
    const identity = createDynamoIdentity(table);
    const owner = await identity.createUser({
      email: "owner@example.com",
      subject: "owner",
    });
    const invited = await identity.createUser({
      email: "invited@example.com",
      subject: "invited",
    });
    const workspace = await identity.bootstrap(
      { name: "Display", timezone: "UTC" },
      owner.id,
    );
    const now = new Date("2026-12-11T00:00:00Z");
    const end = new Date("2026-12-12T00:00:00Z");
    const draft = { organizationId: workspace.id, email: invited.email };
    await identity.createInvitation(
      { ...draft, tokenHash: "expired", expiresAt: now.toISOString() },
      new Date("2026-12-10T00:00:00Z"),
    );
    expect(
      await identity.pendingInvitation(workspace.id, invited.email, now),
    ).toBeUndefined();
    expect(
      await identity.acceptInvitation(
        "expired",
        invited.id,
        invited.email,
        now,
      ),
    ).toBe("expired");
    const revoked = await identity.createInvitation(
      { ...draft, tokenHash: "revoked", expiresAt: end.toISOString() },
      now,
    );
    expect(await identity.revokeInvitation(workspace.id, revoked.id, now)).toBe(
      true,
    );
    expect(
      await identity.acceptInvitation(
        "revoked",
        invited.id,
        invited.email,
        now,
      ),
    ).toBe("not_found");
    const saved = await identity.createInvitation(
      { ...draft, tokenHash: "accepted", expiresAt: end.toISOString() },
      now,
    );
    expect(
      (await identity.pendingInvitation(workspace.id, invited.email, now))?.id,
    ).toBe(saved.id);
    expect(
      await identity.acceptInvitation("accepted", owner.id, owner.email, now),
    ).toBe("wrong_account");
    const outcomes = await Promise.all(
      Array.from({ length: 2 }, () =>
        identity.acceptInvitation("accepted", invited.id, invited.email, now),
      ),
    );
    expect(outcomes.sort()).toEqual(["accepted", "accepted_now"]);
    expect(await identity.revokeInvitation(workspace.id, saved.id, now)).toBe(
      false,
    );
    expect((await identity.membership(workspace.id, invited.id))?.role).toBe(
      "admin",
    );
  });
});

test("serves the local account and invitation HTTP flow using DynamoDB alone", async () => {
  await withDynamoTable(async (table) => {
    const repository = createDynamoIdentity(table);
    const auth = createLocalAccountAuth(
      repository,
      "local-test-only-authentication-secret",
    );
    const app = new Hono();
    app.onError(handleError);
    registerAuthRoutes(app, {
      repository,
      sessions: createDynamoSessions(
        createDynamoSessionStore(table),
        repository,
        auth,
      ),
      auth,
      mailer: { send: async () => undefined },
      publicWebUrl: webOrigin,
    });
    const request = browserRequest(app);
    const post = (path: string, body: object, cookie?: string) =>
      request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(cookie && { cookie }),
        },
        body: JSON.stringify(body),
      });
    const owner = { email: "owner@example.com", password: "dev-only-password" };
    const invited = { ...owner, email: "admin@example.com" };
    expect((await request("/setup/status")).status).toBe(200);
    expect((await post("/auth/register", owner)).status).toBe(201);
    const cookie = loginCookie(await post("/auth/login", owner));
    expect(
      (await post("/setup", { name: "Office", timezone: "UTC" }, cookie))
        .status,
    ).toBe(201);
    const response = await post(
      "/admin/invitations",
      { email: invited.email },
      cookie,
    );
    expect(response.status).toBe(201);
    const { url } = await response.json();
    const token = new URL(url).pathname.split("/").at(-1);
    expect((await post("/auth/register", invited)).status).toBe(201);
    const adminCookie = loginCookie(await post("/auth/login", invited));
    expect(
      (await request("/admin/me", { headers: { cookie: adminCookie } })).status,
    ).toBe(403);
    expect(
      (await post("/invitations/accept", { token }, adminCookie)).status,
    ).toBe(200);
    const admin = await request("/admin/me", {
      headers: { cookie: adminCookie },
    });
    expect(admin.status).toBe(200);
    expect((await admin.json()).membership.role).toBe("admin");
    expect((await post("/auth/logout", {}, adminCookie)).status).toBe(200);
    expect(
      (await request("/auth/session", { headers: { cookie: adminCookie } }))
        .status,
    ).toBe(401);
  });
});
