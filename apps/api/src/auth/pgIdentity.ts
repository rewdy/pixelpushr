import { and, eq, gt, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { firstRow } from "../db/rows";
import { invitations, memberships, organizations, users } from "../db/schema";
import type { IdentityRepository } from "../dynamo/identity";
import { ApiError } from "../http/errors";

const invitationResult = (row: typeof invitations.$inferSelect) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  acceptedAt: row.acceptedAt?.toISOString() ?? null,
});
const userResult = (row: typeof users.$inferSelect) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
});
const workspaceResult = (row: typeof organizations.$inferSelect) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
});
const membershipResult = (row: typeof memberships.$inferSelect) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
});

/** Exposes the existing PostgreSQL identity operations during migration. */
export const createPgIdentity = (db: Database["db"]): IdentityRepository => ({
  async workspace() {
    const row = await db.query.organizations.findFirst();
    return row && workspaceResult(row);
  },
  async userById(id) {
    const row = await db.query.users.findFirst({ where: eq(users.id, id) });
    return row && userResult(row);
  },
  async userByEmail(email) {
    const row = await db.query.users.findFirst({
      where: eq(users.email, email.trim().toLowerCase()),
    });
    return row && userResult(row);
  },
  async userBySubject(subject) {
    const row = await db.query.users.findFirst({
      where: eq(users.subject, subject),
    });
    return row && userResult(row);
  },
  async createUser(input) {
    const values = { ...input, email: input.email.trim().toLowerCase() };
    const [row] = await db
      .insert(users)
      .values(values)
      .onConflictDoNothing()
      .returning();
    if (row) return userResult(row);
    const existing = await db.query.users.findFirst({
      where: eq(users.subject, input.subject),
    });
    if (existing?.email === values.email && !input.localPasswordHash)
      return userResult(existing);
    throw new ApiError(409, "conflict", "Account already exists");
  },
  async bootstrap(input, userId) {
    return db.transaction(async (transaction) => {
      await transaction.execute(sql`select pg_advisory_xact_lock(73250113)`);
      const existing = await transaction
        .select({ id: organizations.id })
        .from(organizations)
        .limit(1);
      if (existing.length)
        throw new ApiError(
          409,
          "conflict",
          "Organization setup is already complete",
        );
      const organization = firstRow(
        await transaction.insert(organizations).values(input).returning(),
      );
      await transaction
        .insert(memberships)
        .values({ organizationId: organization.id, userId, role: "owner" });
      return workspaceResult(organization);
    });
  },
  async updateWorkspace(id, input) {
    return workspaceResult(
      firstRow(
        await db
          .update(organizations)
          .set(input)
          .where(eq(organizations.id, id))
          .returning(),
      ),
    );
  },
  async membership(org, id) {
    const row = await db.query.memberships.findFirst({
      where: and(
        eq(memberships.organizationId, org),
        eq(memberships.userId, id),
      ),
    });
    return row && membershipResult(row);
  },
  async members(org) {
    return (
      await db.query.memberships.findMany({
        where: eq(memberships.organizationId, org),
      })
    ).map(membershipResult);
  },
  async invitations(org) {
    return (
      await db.query.invitations.findMany({
        where: eq(invitations.organizationId, org),
      })
    ).map(invitationResult);
  },
  async invitationByToken(tokenHash) {
    const row = await db.query.invitations.findFirst({
      where: eq(invitations.tokenHash, tokenHash),
    });
    return row && invitationResult(row);
  },
  async pendingInvitation(org, email, now) {
    const row = await db.query.invitations.findFirst({
      where: and(
        eq(invitations.organizationId, org),
        eq(invitations.email, email),
        eq(invitations.status, "pending"),
        gt(invitations.expiresAt, now),
      ),
    });
    return row && invitationResult(row);
  },
  async createInvitation(input, now = new Date()) {
    const existing = await db.query.users.findFirst({
      where: eq(users.email, input.email),
    });
    if (
      existing &&
      (await db.query.memberships.findFirst({
        where: and(
          eq(memberships.organizationId, input.organizationId),
          eq(memberships.userId, existing.id),
        ),
      }))
    )
      throw new ApiError(
        409,
        "conflict",
        "This user is already an administrator",
      );
    const pending = await db.query.invitations.findFirst({
      where: and(
        eq(invitations.organizationId, input.organizationId),
        eq(invitations.email, input.email),
        eq(invitations.status, "pending"),
        gt(invitations.expiresAt, now),
      ),
    });
    if (pending)
      throw new ApiError(
        409,
        "conflict",
        "A pending invitation already exists for this email",
      );
    return invitationResult(
      firstRow(
        await db
          .insert(invitations)
          .values({ ...input, expiresAt: new Date(input.expiresAt) })
          .returning(),
      ),
    );
  },
  async revokeInvitation(org, id, now = new Date()) {
    const [row] = await db
      .delete(invitations)
      .where(
        and(
          eq(invitations.organizationId, org),
          eq(invitations.id, id),
          eq(invitations.status, "pending"),
          gt(invitations.expiresAt, now),
        ),
      )
      .returning({ id: invitations.id });
    return Boolean(row);
  },
  async acceptInvitation(tokenHash, userId, email, now = new Date()) {
    return db.transaction(async (transaction) => {
      await transaction.execute(
        sql`select id from invitations where token_hash = ${tokenHash} for update`,
      );
      const invitation = await transaction.query.invitations.findFirst({
        where: eq(invitations.tokenHash, tokenHash),
      });
      if (!invitation) return "not_found";
      if (invitation.status !== "pending") return invitation.status;
      if (invitation.expiresAt <= now) {
        await transaction
          .update(invitations)
          .set({ status: "expired" })
          .where(eq(invitations.id, invitation.id));
        return "expired";
      }
      if (email.toLowerCase() !== invitation.email) return "wrong_account";
      const existing = await transaction.query.memberships.findFirst({
        where: and(
          eq(memberships.organizationId, invitation.organizationId),
          eq(memberships.userId, userId),
        ),
      });
      if (existing) return "already_member";
      await transaction.insert(memberships).values({
        organizationId: invitation.organizationId,
        userId,
        role: "admin",
      });
      await transaction
        .update(invitations)
        .set({ status: "accepted", acceptedAt: now })
        .where(eq(invitations.id, invitation.id));
      return "accepted_now";
    });
  },
});
