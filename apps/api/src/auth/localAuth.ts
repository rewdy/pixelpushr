import { jwtVerify, SignJWT } from "jose";
import type { Database } from "../db/client";
import type { IdentityRepository } from "../dynamo/identity";
import { ApiError } from "../http/errors";
import { createPgIdentity } from "./pgIdentity";
import type { AuthProvider } from "./provider";

/** Implements a development identity provider using the application account store. */
export const createLocalAccountAuth = (
  accounts: Pick<IdentityRepository, "createUser" | "userByEmail">,
  secret: string,
): AuthProvider => {
  const key = new TextEncoder().encode(secret);
  return {
    signUp: async (email, password) => {
      const normalized = email.trim().toLowerCase();
      const subject = crypto.randomUUID();
      await accounts.createUser({
        subject,
        email: normalized,
        localPasswordHash: await Bun.password.hash(password),
      });
      return { subject, confirmationRequired: false };
    },
    confirm: async () => undefined,
    signIn: async (email, password) => {
      const user = await accounts.userByEmail(email);
      if (
        !user?.localPasswordHash ||
        !(await Bun.password.verify(password, user.localPasswordHash))
      )
        throw new ApiError(401, "unauthorized", "Invalid email or password");
      const accessToken = await new SignJWT({ email: user.email })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(user.subject)
        .setIssuer("pixelpushr-local")
        .setAudience("pixelpushr-admin")
        .setIssuedAt()
        .setExpirationTime("12h")
        .sign(key);
      return { accessToken, expiresIn: 43200 };
    },
    verify: async (token) => {
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: "pixelpushr-local",
          audience: "pixelpushr-admin",
        });
        if (!payload.sub || typeof payload.email !== "string")
          throw new Error("Missing identity claims");
        return { subject: payload.sub, email: payload.email };
      } catch {
        throw new ApiError(401, "unauthorized", "Invalid or expired session");
      }
    },
  };
};

/** Connects the local identity provider to the legacy runtime. */
export const createLocalAuth = (db: Database["db"], secret: string) =>
  createLocalAccountAuth(createPgIdentity(db), secret);
