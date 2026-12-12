import { createHash } from "node:crypto";

type Key = { pk: string; sk: string };

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const normalizeEmail = (email: string) => email.trim().toLowerCase();
const key = (pk: string, sk = "META"): Key => ({ pk, sk });
export const workspaceKey = key("WORKSPACE", "IDENTITY");
export const userKey = (id: string) => key(`USER#${id}`);
export const emailKey = (email: string) =>
  key(`EMAIL#${digest(normalizeEmail(email))}`);
export const subjectKey = (subject: string) =>
  key(`SUBJECT#${digest(subject)}`);
export const memberKey = (org: string, id: string) =>
  key(`ORG#${org}`, `MEMBER#${id}`);
export const invitationKey = (org: string, id: string) =>
  key(`ORG#${org}`, `INVITE#${id}`);
export const tokenKey = (hash: string) => key(`INVITE#${hash}`);
export const pendingKey = (org: string, email: string) =>
  key(`ORG#${org}`, `PENDING#${digest(email)}`);
