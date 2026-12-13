import type {
  CreateInvitationResponse,
  SendInvitationEmailResponse,
} from "@pixelpushr/contracts/invitations";
import type { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { z } from "zod";
import type { Database } from "../db/client";
import type { IdentityRepository } from "../dynamo/identity";
import { ApiError } from "../http/errors";
import { parseJsonBody } from "../http/validation";
import type { MediaStorage } from "../media/storage";
import type { createDynamoSessions } from "./dynamoSessions";
import { getAdmin, getOwner, sessionCredential } from "./guard";
import { type InvitationMailer, submitInvitationEmail } from "./mailer";
import type { AuthProvider } from "./provider";
import { sessionLifetimeSeconds } from "./sessionStorage";
import { sessionCookieName } from "./sessions";

export type AppDependencies = {
  db: Database["db"];
  auth: AuthProvider;
  mailer: InvitationMailer;
  publicWebUrl: string;
  initialOwnerEmail?: string;
  sessionEncryptionKey?: string;
  storage?: MediaStorage;
  maxImageBytes?: number;
  maxVideoBytes?: number;
  maintenance?: boolean;
};

const registerSchema = z.object({
  email: z.email().transform((value) => value.trim().toLowerCase()),
  password: z.string().min(12).max(128),
});
const confirmSchema = z.object({ email: z.email(), code: z.string().min(1) });
const setupSchema = z.object({
  name: z.string().trim().min(1).max(160),
  timezone: z.string().min(1).max(100),
});
const inviteSchema = z.object({
  email: z.email().transform((value) => value.trim().toLowerCase()),
});
const acceptSchema = z.object({ token: z.string().min(20) });

const hashToken = async (token: string) =>
  Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
  ).toString("hex");

/** Registers first-run, session, and administrator protection endpoints. */
export const registerAuthRoutes = (
  app: Hono,
  {
    auth,
    mailer,
    publicWebUrl,
    initialOwnerEmail,
    repository: accounts,
    sessions,
  }: Pick<
    AppDependencies,
    "auth" | "mailer" | "publicWebUrl" | "initialOwnerEmail"
  > & {
    repository: IdentityRepository;
    sessions: ReturnType<typeof createDynamoSessions>;
  },
) => {
  const origin = new URL(publicWebUrl).origin;
  const cookieOptions = {
    httpOnly: true,
    secure: origin.startsWith("https:"),
    sameSite: "Lax" as const,
    path: "/",
  };
  app.use("*", async (context, next) => {
    const path = context.req.path;
    const protectedPath =
      path.startsWith("/admin/") ||
      path.startsWith("/auth/") ||
      path === "/setup" ||
      path === "/invitations/accept";
    if (protectedPath) {
      context.header("Cache-Control", "no-store");
      if (
        !["GET", "HEAD", "OPTIONS"].includes(context.req.method) &&
        context.req.header("origin") !== origin
      )
        throw new ApiError(
          403,
          "forbidden",
          "This request must come from the pixelpushr site.",
        );
    }
    await next();
  });
  app.use("/admin/*", async (context, next) => {
    const { user } = await sessions.resolve(sessionCredential(context));
    const workspace = await accounts.workspace();
    const membership =
      workspace && (await accounts.membership(workspace.id, user.id));
    if (!membership)
      throw new ApiError(
        403,
        "membership_required",
        "This account is not an administrator. Accept an invitation to continue.",
      );
    context.set("admin", {
      user: { ...user, createdAt: new Date(user.createdAt) },
      membership: { ...membership, createdAt: new Date(membership.createdAt) },
    });
    await next();
  });

  app.get("/setup/status", async (context) => {
    const existing = await accounts.workspace();
    return context.json({ setupRequired: !existing });
  });

  app.post("/auth/register", async (context) => {
    const body = await parseJsonBody(context, registerSchema);
    const organization = await accounts.workspace();
    if (organization) {
      const invitation = await accounts.pendingInvitation(
        organization.id,
        body.email,
        new Date(),
      );
      if (!invitation)
        throw new ApiError(
          403,
          "forbidden",
          "An active invitation is required",
        );
    }
    const result = await auth.signUp(body.email, body.password);
    await accounts.createUser({ subject: result.subject, email: body.email });
    return context.json(
      { confirmationRequired: result.confirmationRequired },
      201,
    );
  });

  app.post("/auth/confirm", async (context) => {
    const body = await parseJsonBody(context, confirmSchema);
    await auth.confirm(body.email, body.code);
    return context.json({ confirmed: true });
  });

  app.post("/auth/login", async (context) => {
    const body = await parseJsonBody(context, registerSchema);
    const credential = await sessions.login(
      body.email,
      body.password,
      sessionCredential(context),
    );
    setCookie(context, sessionCookieName, credential, {
      ...cookieOptions,
      maxAge: sessionLifetimeSeconds,
    });
    return context.json({ signedIn: true });
  });

  app.get("/auth/session", async (context) => {
    await sessions.resolve(sessionCredential(context));
    return context.json({ signedIn: true });
  });

  app.post("/auth/logout", async (context) => {
    await sessions.logout(sessionCredential(context));
    setCookie(context, sessionCookieName, "", { ...cookieOptions, maxAge: 0 });
    return context.json({ signedOut: true });
  });

  app.post("/setup", async (context) => {
    const identity = await sessions.resolve(
      sessionCredential(context),
      Boolean(initialOwnerEmail),
    );
    const body = await parseJsonBody(context, setupSchema);
    try {
      new Intl.DateTimeFormat("en", { timeZone: body.timezone });
    } catch {
      throw new ApiError(400, "invalid_request", "Invalid IANA timezone", [
        {
          path: "timezone",
          message: "Enter an IANA timezone such as America/Chicago",
        },
      ]);
    }
    if (
      initialOwnerEmail &&
      identity.email.toLowerCase() !== initialOwnerEmail
    ) {
      if (await accounts.workspace())
        throw new ApiError(
          409,
          "conflict",
          "Organization setup is already complete",
        );
      throw new ApiError(
        403,
        "forbidden",
        "Workspace setup requires the designated owner's verified email",
      );
    }
    const created = await accounts.bootstrap(body, identity.user.id);
    return context.json({ organization: created }, 201);
  });

  app.get("/admin/me", async (context) => {
    const { user, membership } = getAdmin(context);
    const organization = await accounts.workspace();
    return context.json({
      user: { id: user.id, email: user.email, name: user.name },
      membership,
      organization,
    });
  });

  app.get("/admin/members", async (context) => {
    const { membership } = getAdmin(context);
    const rows = await Promise.all(
      (await accounts.members(membership.organizationId)).map(
        async (member) => {
          const user = await accounts.userById(member.userId);
          return (
            user && {
              id: user.id,
              email: user.email,
              name: user.name,
              role: member.role,
              joinedAt: member.createdAt,
            }
          );
        },
      ),
    );
    return context.json({ members: rows.filter((row) => row !== undefined) });
  });

  app.patch("/admin/organization", async (context) => {
    const membership = getOwner(context);
    const body = await parseJsonBody(context, setupSchema);
    try {
      new Intl.DateTimeFormat("en", { timeZone: body.timezone });
    } catch {
      throw new ApiError(400, "invalid_request", "Invalid IANA timezone", [
        {
          path: "timezone",
          message: "Enter an IANA timezone such as America/Chicago",
        },
      ]);
    }
    const organization = await accounts.updateWorkspace(
      membership.organizationId,
      body,
    );
    return context.json({ organization });
  });

  const invitationUrl = (token: string) =>
    `${publicWebUrl.replace(/\/$/, "")}/invite/${token}`;

  app.get("/admin/invitations", async (context) => {
    const membership = getOwner(context);
    const records = await accounts.invitations(membership.organizationId);
    return context.json({
      invitations: records.map(({ tokenHash: _tokenHash, ...invitation }) => ({
        ...invitation,
        status:
          invitation.status === "pending" &&
          invitation.expiresAt <= new Date().toISOString()
            ? "expired"
            : invitation.status,
      })),
    });
  });

  app.post("/admin/invitations", async (context) => {
    const membership = getOwner(context);
    const { email } = await parseJsonBody(context, inviteSchema);
    const token = Buffer.from(
      crypto.getRandomValues(new Uint8Array(32)),
    ).toString("base64url");
    const record = await accounts.createInvitation({
      organizationId: membership.organizationId,
      email,
      tokenHash: await hashToken(token),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    context.header("Cache-Control", "no-store");
    return context.json(
      {
        invitation: {
          id: record.id,
          email: record.email,
          status: record.status,
          expiresAt: record.expiresAt,
        },
        url: invitationUrl(token),
      } satisfies CreateInvitationResponse,
      201,
    );
  });

  app.delete("/admin/invitations/:id", async (context) => {
    const membership = getOwner(context);
    const id = z.uuid().safeParse(context.req.param("id"));
    if (!id.success)
      throw new ApiError(400, "invalid_request", "Invalid invitation ID");
    const revoked = await accounts.revokeInvitation(
      membership.organizationId,
      id.data,
    );
    if (!revoked)
      throw new ApiError(404, "not_found", "Pending invitation not found");
    return context.json({ revoked: true });
  });

  app.post("/admin/invitations/email", async (context) => {
    const membership = getOwner(context);
    const { token } = await parseJsonBody(context, acceptSchema);
    const invitation = await accounts.invitationByToken(await hashToken(token));
    if (invitation?.organizationId !== membership.organizationId)
      throw new ApiError(404, "not_found", "Invitation not found");
    if (
      invitation.status === "expired" ||
      invitation.expiresAt <= new Date().toISOString()
    )
      throw new ApiError(410, "conflict", "Invitation has expired");
    if (invitation.status === "accepted")
      throw new ApiError(
        409,
        "conflict",
        "Invitation has already been accepted",
      );
    const emailStatus = await submitInvitationEmail(
      mailer,
      invitation.email,
      invitationUrl(token),
    );
    return context.json<SendInvitationEmailResponse>({ emailStatus });
  });

  app.post("/invitations/accept", async (context) => {
    const identity = await sessions.resolve(sessionCredential(context), true);
    const { token } = await parseJsonBody(context, acceptSchema);
    const tokenHash = await hashToken(token);
    const result = await accounts.acceptInvitation(
      tokenHash,
      identity.user.id,
      identity.email,
    );
    if (result === "not_found")
      throw new ApiError(404, "not_found", "Invitation not found");
    if (result === "expired")
      throw new ApiError(410, "conflict", "Invitation has expired");
    if (result === "wrong_account")
      throw new ApiError(
        403,
        "forbidden",
        "Sign in with the invited email address",
      );
    if (result === "already_member")
      throw new ApiError(
        409,
        "conflict",
        "This user is already an administrator",
      );
    if (result === "accepted")
      throw new ApiError(
        409,
        "conflict",
        "Invitation has already been accepted",
      );
    return context.json({ accepted: true });
  });
};
