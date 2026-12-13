import { setTimeout } from "node:timers/promises";
import type { createDynamoIdentity } from "../dynamo/identity";
import type {
  createDynamoSessionStore,
  SessionRecord,
} from "../dynamo/sessions";
import { ApiError } from "../http/errors";
import type { AuthProvider } from "./provider";
import {
  newSessionCredential,
  sessionDigest,
  sessionEncryption,
  sessionLifetimeSeconds,
} from "./sessionStorage";
import { sessionRequired } from "./sessions";

type Credentials = {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
};
const ended = () =>
  new ApiError(
    401,
    "session_ended",
    "Your session ended. Sign in again to continue.",
  );
const temporary = () =>
  new ApiError(
    503,
    "auth_unavailable",
    "Session renewal is in progress. Try again.",
  );

/** Resolves DynamoDB-backed application sessions while enforcing the original deadline. */
export const createDynamoSessions = (
  store: ReturnType<typeof createDynamoSessionStore>,
  identity: ReturnType<typeof createDynamoIdentity>,
  auth: AuthProvider,
  key?: string,
  now = Date.now,
) => {
  const encryption = key ? sessionEncryption(key) : undefined;
  if (auth.renew && !encryption)
    throw new Error("Missing session encryption configuration");
  const credentialsFor = ({ providerCredentials, digest }: SessionRecord) => {
    if (!providerCredentials) return;
    if (!encryption)
      throw new Error("Missing session encryption configuration");
    return JSON.parse(
      encryption.open(providerCredentials, digest),
    ) as Credentials;
  };
  const load = async (digest: string) => {
    const record = await store.read(digest);
    if (!record || record.expiresAt <= now()) throw ended();
    return record;
  };
  const revoke = async (refreshToken: string) => {
    try {
      await auth.revoke?.(refreshToken);
    } catch {
      console.warn(
        JSON.stringify({ event: "provider_session_revocation_failed" }),
      );
    }
  };
  const refresh = async (record: SessionRecord, credentials: Credentials) => {
    if (!auth.renew || !encryption || !record.providerCredentials)
      throw ended();
    const { digest } = record;
    const lease = await store.claimRefresh(
      digest,
      record.providerCredentials,
      now(),
    );
    if (!lease) return;
    try {
      const startedAt = now();
      const next = await auth.renew(credentials.refreshToken);
      const providerIdentity = await auth.verify(next.accessToken);
      const user = await identity.userById(record.userId);
      if (!next.refreshToken || providerIdentity.subject !== user?.subject)
        throw ended();
      const updated = {
        accessToken: next.accessToken,
        refreshToken: next.refreshToken,
        accessExpiresAt: startedAt + next.expiresIn * 1000,
      };
      if (
        !(await store.finishRefresh(
          digest,
          lease,
          encryption.seal(JSON.stringify(updated), digest),
          now(),
        ))
      ) {
        const current = await store.read(digest);
        if (!current || current.expiresAt <= now()) {
          await revoke(updated.refreshToken);
          throw ended();
        }
        throw temporary();
      }
      return updated;
    } catch (error) {
      if (error instanceof ApiError && error.code === "session_ended")
        await store.endRefresh(digest, lease, now());
      else await store.releaseRefresh(digest, lease);
      throw error;
    }
  };

  return {
    async login(email: string, password: string, previous?: string) {
      const result = await auth.signIn(email, password);
      const issued = now();
      const account = await auth.verify(result.accessToken);
      const user = await identity.userBySubject(account.subject);
      if (!user)
        throw new ApiError(401, "unauthorized", "Registered account required");
      const credential = newSessionCredential();
      const digest = sessionDigest(credential);
      let providerCredentials: string | undefined;
      if (encryption && auth.renew) {
        if (!result.refreshToken)
          throw new Error("Missing provider session credentials");
        providerCredentials = encryption.seal(
          JSON.stringify({
            accessToken: result.accessToken,
            refreshToken: result.refreshToken,
            accessExpiresAt: issued + result.expiresIn * 1000,
          } satisfies Credentials),
          digest,
        );
      }
      await store.save(
        {
          digest,
          userId: user.id,
          expiresAt: issued + sessionLifetimeSeconds * 1000,
          providerCredentials,
        },
        previous ? sessionDigest(previous) : undefined,
      );
      return credential;
    },
    async resolve(credential: string | undefined, verifiedEmail = false) {
      if (!credential) throw sessionRequired();
      if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) throw ended();
      const digest = sessionDigest(credential);
      let record = await load(digest);
      let credentials = credentialsFor(record);
      for (
        let attempt = 0;
        credentials && credentials.accessExpiresAt <= now() + 5000;
        attempt++
      ) {
        const renewed = await refresh(record, credentials);
        if (renewed) {
          credentials = renewed;
          break;
        }
        if (attempt >= 15) throw temporary();
        await setTimeout(Math.min(200 * (attempt + 1), 1_000));
        record = await load(digest);
        credentials = credentialsFor(record);
      }
      const user = await identity.userById(record.userId);
      if (!user) throw ended();
      let email = user.email;
      if (verifiedEmail && credentials) {
        try {
          email = (
            await auth.verify(credentials.accessToken, {
              requireVerifiedEmail: true,
            })
          ).email;
        } catch (error) {
          if (error instanceof ApiError && error.code === "session_ended")
            await store.remove(digest);
          throw error;
        }
      }
      await load(digest);
      return { user, email };
    },
    async logout(credential?: string) {
      if (!credential) return;
      const record = await store.remove(sessionDigest(credential));
      const credentials = record && credentialsFor(record);
      if (credentials) await revoke(credentials.refreshToken);
    },
  };
};
