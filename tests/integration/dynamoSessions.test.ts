import { expect, test } from "bun:test";
import { createDynamoSessions } from "../../apps/api/src/auth/dynamoSessions";
import {
  sessionDigest,
  sessionLifetimeSeconds,
} from "../../apps/api/src/auth/sessionStorage";
import { createDynamoIdentity } from "../../apps/api/src/dynamo/identity";
import { createDynamoSessionStore } from "../../apps/api/src/dynamo/sessions";
import { ApiError } from "../../apps/api/src/http/errors";
import { withDynamoTable } from "../helpers/dynamoTable";

test("session replacement, refresh fencing, expiry and logout use one key", async () => {
  await withDynamoTable(async (table) => {
    const sessions = createDynamoSessionStore(table);
    const now = Date.now();
    const record = {
      digest: "old",
      userId: "person",
      expiresAt: now + 20_000,
      providerCredentials: "sealed",
    };
    await sessions.save(record);
    await sessions.save({ ...record, digest: "live" }, record.digest);
    expect(await sessions.read(record.digest)).toBeUndefined();
    const leases = await Promise.all([
      sessions.claimRefresh("live", "sealed", now),
      sessions.claimRefresh("live", "sealed", now),
    ]);
    expect(leases.filter(Boolean)).toHaveLength(1);
    const expiredLease = leases.find(Boolean);
    const newLease = await sessions.claimRefresh(
      "live",
      "sealed",
      now + 16_000,
    );
    expect(newLease).toBeDefined();
    if (!expiredLease || !newLease) throw new Error("Missing refresh lease");
    expect(
      await sessions.finishRefresh("live", expiredLease, "stale", now + 16_001),
    ).toBe(false);
    expect(
      await sessions.finishRefresh("live", newLease, "current", now + 16_001),
    ).toBe(true);
    expect((await sessions.read("live"))?.expiresAt).toBe(record.expiresAt);
    expect(
      await sessions.claimRefresh("live", "current", record.expiresAt),
    ).toBeUndefined();
    const granted = await sessions.claimRefresh(
      "live",
      "current",
      now + 17_000,
    );
    expect(granted).toBeDefined();
    if (!granted) throw new Error("Missing refresh lease");
    expect((await sessions.remove("live"))?.providerCredentials).toBe(
      "current",
    );
    expect(
      await sessions.finishRefresh("live", granted, "late", now + 17_100),
    ).toBe(false);
    expect(await sessions.read("live")).toBeUndefined();
  });
});

test("encrypted session renewal retries a temporary failure and respects the deadline", async () => {
  await withDynamoTable(async (table) => {
    const store = createDynamoSessionStore(table);
    const identity = createDynamoIdentity(table);
    const user = await identity.createUser({
      subject: "person",
      email: "person@example.com",
    });
    let now = Date.now();
    let renewals = 0;
    const sessions = createDynamoSessions(
      store,
      identity,
      {
        signUp: async () => ({
          subject: user.subject,
          confirmationRequired: false,
        }),
        confirm: async () => undefined,
        signIn: async () => ({
          accessToken: "original-access",
          refreshToken: "original-refresh",
          expiresIn: 900,
        }),
        verify: async () => ({ subject: user.subject, email: user.email }),
        renew: async () => {
          renewals++;
          if (renewals === 1)
            throw new ApiError(503, "auth_unavailable", "Retry");
          return {
            accessToken: "updated-access",
            refreshToken: "updated-refresh",
            expiresIn: 900,
          };
        },
      },
      "aa".repeat(32),
      () => now,
    );
    const credential = await sessions.login(user.email, "unused");
    const initial = await store.read(sessionDigest(credential));
    expect(initial?.providerCredentials).toBeDefined();
    expect(initial?.providerCredentials).not.toContain("original-refresh");
    now += sessionLifetimeSeconds * 1000 - 100;
    await expect(sessions.resolve(credential)).rejects.toMatchObject({
      code: "auth_unavailable",
    });
    const resolved = await Promise.all([
      sessions.resolve(credential),
      sessions.resolve(credential),
    ]);
    expect(resolved.map(({ user }) => user.id)).toEqual([user.id, user.id]);
    expect(renewals).toBe(2);
    expect((await store.read(sessionDigest(credential)))?.expiresAt).toBe(
      initial?.expiresAt,
    );
    now += 100;
    await expect(sessions.resolve(credential)).rejects.toMatchObject({
      code: "session_ended",
    });
  });
});

test("logout during provider renewal prevents the write and revokes the new credentials", async () => {
  await withDynamoTable(async (table) => {
    const store = createDynamoSessionStore(table);
    const identity = createDynamoIdentity(table);
    const user = await identity.createUser({
      subject: "person",
      email: "person@example.com",
    });
    let now = Date.now();
    let begin = () => {};
    let finish = () => {};
    const started = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const finishProvider = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const revoked: string[] = [];
    const sessions = createDynamoSessions(
      store,
      identity,
      {
        signUp: async () => ({
          subject: user.subject,
          confirmationRequired: false,
        }),
        confirm: async () => undefined,
        signIn: async () => ({
          accessToken: "old",
          refreshToken: "old",
          expiresIn: 900,
        }),
        verify: async () => ({ subject: user.subject, email: user.email }),
        renew: async () => {
          begin();
          await finishProvider;
          return { accessToken: "new", refreshToken: "new", expiresIn: 900 };
        },
        revoke: async (token) => {
          revoked.push(token);
        },
      },
      "aa".repeat(32),
      () => now,
    );
    const credential = await sessions.login(user.email, "unused");
    now += 900_000;
    const renewing = sessions.resolve(credential);
    const renewalOutcome = renewing.catch((error: unknown) => error);
    await started;
    await sessions.logout(credential);
    finish();
    expect(await renewalOutcome).toMatchObject({ code: "session_ended" });
    expect(revoked).toContain("new");
    await expect(sessions.resolve(credential)).rejects.toMatchObject({
      code: "session_ended",
    });
  });
});
