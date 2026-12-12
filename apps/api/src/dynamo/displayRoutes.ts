import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { getAdmin } from "../auth/guard";
import {
  alwaysSchema,
  displaySchema,
  editAssignmentSchema,
  editSchedule,
  overrideSchema,
  previewSchedule,
  scheduledSchema,
  schedulePreviewSchema,
  serializeAssignment,
} from "../displays/assignmentSettings";
import { validateRecurrence } from "../displays/recurrenceValidation";
import { localTimeToInstant } from "../displays/schedules";
import { ApiError } from "../http/errors";
import { parsePagination } from "../http/pagination";
import { parseJsonBody } from "../http/validation";
import type { createDynamoContent, Revision } from "./content";
import type { ContentRows } from "./contentRows";
import type { createDynamoIdentity } from "./identity";
import type { createDynamoPlayer } from "./player";

type Display = ContentRows["displays"];
type Assignment = ContentRows["assignments"];
type Schedule = ContentRows["rules"];
const missingDisplay = () =>
  new ApiError(404, "not_found", "Display not found");
const scheduleDates = (rule: Schedule) => ({
  ...rule,
  startAt: new Date(rule.startAt),
  endAt: new Date(rule.endAt),
  recurrenceUntil: rule.recurrenceUntil ? new Date(rule.recurrenceUntil) : null,
});
const compareAssignments = (a: Assignment, b: Assignment) =>
  a.position - b.position ||
  a.createdAt.localeCompare(b.createdAt) ||
  a.id.localeCompare(b.id);

type Dependencies = {
  content: ReturnType<typeof createDynamoContent>;
  player: ReturnType<typeof createDynamoPlayer>;
  identity: ReturnType<typeof createDynamoIdentity>;
  publicWebUrl: string;
};

/** Registers display and assignment administration backed by immutable content revisions. */
export const registerDynamoDisplayRoutes = (
  app: Hono,
  { content, player, identity, publicWebUrl }: Dependencies,
) => {
  const playerUrl = (token: string) =>
    `${publicWebUrl.replace(/\/$/, "")}/player/${token}`;
  const present = async ({
    playerToken,
    playerTokenHash: _hash,
    ...display
  }: Display) => ({
    ...display,
    lastSeenAt: null,
    lastHealth: null,
    ...(await player.health(display.id)),
    playerUrl: playerUrl(playerToken),
  });
  const displayAt = async (org: string, id: string) => {
    const revision = await content.revision(org);
    const display = (
      await content.readIds<Display>(org, revision, "displays", [id])
    ).get(id);
    if (!display) throw missingDisplay();
    return { revision, display };
  };
  const assignmentRows = async (
    org: string,
    revision: Revision,
    displayId: string,
  ) => {
    const rows = await content.read<Assignment>(
      org,
      revision,
      "assignments",
      displayId,
    );
    const [playlists, schedules] = await Promise.all([
      content.readIds<ContentRows["playlists"]>(
        org,
        revision,
        "playlists",
        rows.map(({ playlistId }) => playlistId),
      ),
      content.readIds<Schedule>(
        org,
        revision,
        "rules",
        rows.flatMap(({ scheduleRuleId }) =>
          scheduleRuleId ? [scheduleRuleId] : [],
        ),
      ),
    ]);
    return rows.sort(compareAssignments).flatMap((assignment) => {
      const playlist = playlists.get(assignment.playlistId);
      if (!playlist) return [];
      const rule =
        assignment.scheduleRuleId && schedules.get(assignment.scheduleRuleId);
      return [
        {
          assignment,
          name: playlist.name,
          schedule: rule ? scheduleDates(rule) : null,
        },
      ];
    });
  };

  app.get("/admin/displays", async (context) => {
    const {
      membership: { organizationId: org },
    } = getAdmin(context);
    const pagination = parsePagination((key) => context.req.query(key));
    const revision = await content.revision(org);
    const all = await content.read<Display>(org, revision, "displays");
    all.sort(
      (a, b) =>
        a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
        a.id.localeCompare(b.id),
    );
    const start = pagination ? (pagination.page - 1) * pagination.pageSize : 0;
    const rows = pagination
      ? all.slice(start, start + pagination.pageSize)
      : all;
    return context.json({
      displays: await Promise.all(rows.map(present)),
      ...(pagination ? { ...pagination, total: all.length } : {}),
    });
  });

  app.post("/admin/displays", async (context) => {
    const {
      membership: { organizationId: org },
    } = getAdmin(context);
    const { name } = await parseJsonBody(context, displaySchema);
    const revision = await content.revision(org);
    const displays = await content.read<Display>(org, revision, "displays");
    const token = randomBytes(32).toString("base64url");
    const display = {
      id: randomUUID(),
      organizationId: org,
      name,
      createdAt: new Date().toISOString(),
      playerToken: token,
      playerTokenHash: createHash("sha256").update(token).digest("hex"),
    };
    await player.claimToken(display.playerTokenHash, {
      organizationId: org,
      displayId: display.id,
    });
    await content.publish(org, revision, { displays: [...displays, display] });
    return context.json({ display: await present(display) }, 201);
  });

  app.patch("/admin/displays/:id", async (context) => {
    const {
      membership: { organizationId: org },
    } = getAdmin(context);
    const { name } = await parseJsonBody(context, displaySchema);
    const { display, revision } = await displayAt(org, context.req.param("id"));
    const displays = await content.read<Display>(org, revision, "displays");
    await content.publish(org, revision, {
      displays: displays.map((row) =>
        row.id === display.id ? { ...row, name } : row,
      ),
    });
    return context.json({
      display: {
        id: display.id,
        name,
        playerUrl: playerUrl(display.playerToken),
      },
    });
  });

  app.get("/admin/displays/:id/assignments", async (context) => {
    const {
      membership: { organizationId: org },
    } = getAdmin(context);
    const { display, revision } = await displayAt(org, context.req.param("id"));
    const rows = await assignmentRows(org, revision, display.id);
    return context.json({
      assignments: rows.map(({ assignment, name, schedule }) =>
        serializeAssignment(assignment, schedule, name),
      ),
    });
  });

  app.patch(
    "/admin/displays/:id/assignments/:assignmentId",
    async (context) => {
      const {
        membership: { organizationId: org },
      } = getAdmin(context);
      const body = await parseJsonBody(context, editAssignmentSchema);
      const { display, revision } = await displayAt(
        org,
        context.req.param("id"),
      );
      const id = context.req.param("assignmentId");
      const row = (await assignmentRows(org, revision, display.id)).find(
        ({ assignment }) => assignment.id === id,
      );
      if (
        !row ||
        row.assignment.mode === "always" ||
        !row.assignment.scheduleRuleId
      )
        throw new ApiError(404, "not_found", "Editable assignment not found");
      const { assignment, name, schedule } = row;
      if (!schedule)
        throw new ApiError(404, "not_found", "Assignment schedule not found");
      const changes = editSchedule(assignment, schedule, body);
      if (!changes)
        return context.json({
          assignment: serializeAssignment(assignment, schedule, name),
        });
      const updatedSchedule = { ...schedule, ...changes };
      const rules = await content.read<Schedule>(org, revision, "rules");
      const storedRule = {
        ...updatedSchedule,
        startAt: updatedSchedule.startAt.toISOString(),
        endAt: updatedSchedule.endAt.toISOString(),
        recurrenceUntil: updatedSchedule.recurrenceUntil?.toISOString() ?? null,
      };
      const updated =
        body.priority === undefined
          ? assignment
          : { ...assignment, priority: body.priority };
      const all =
        body.priority === undefined
          ? undefined
          : await content.read<Assignment>(org, revision, "assignments");
      await content.publish(org, revision, {
        rules: rules.map((rule) =>
          rule.id === schedule.id ? storedRule : rule,
        ),
        ...(all && {
          assignments: all.map((entry) => (entry.id === id ? updated : entry)),
        }),
      });
      return context.json({
        assignment: serializeAssignment(updated, updatedSchedule, name),
      });
    },
  );

  app.post("/admin/displays/:id/schedule-preview", async (context) => {
    const {
      membership: { organizationId: org },
    } = getAdmin(context);
    const body = await parseJsonBody(context, schedulePreviewSchema);
    const { display, revision } = await displayAt(org, context.req.param("id"));
    const workspace = await identity.workspace();
    if (!workspace || workspace.id !== org) throw missingDisplay();
    const rows = await assignmentRows(org, revision, display.id);
    return context.json(
      previewSchedule(
        rows.flatMap(({ schedule, ...row }) =>
          schedule ? [{ ...row, schedule }] : [],
        ),
        workspace,
        body,
      ),
    );
  });

  for (const [suffix, mode] of [
    ["schedules", "scheduled"],
    ["overrides", "override"],
  ] as const) {
    app.post(`/admin/displays/:id/${suffix}`, async (context) => {
      const {
        membership: { organizationId: org },
      } = getAdmin(context);
      const body =
        mode === "scheduled"
          ? await parseJsonBody(context, scheduledSchema)
          : await parseJsonBody(context, overrideSchema);
      const id = context.req.param("id");
      const revision = await content.revision(org);
      const [displays, playlists, workspace, assignments, rules] =
        await Promise.all([
          content.readIds<Display>(org, revision, "displays", [id]),
          content.readIds<ContentRows["playlists"]>(
            org,
            revision,
            "playlists",
            [body.playlistId],
          ),
          identity.workspace(),
          content.read<Assignment>(org, revision, "assignments"),
          content.read<Schedule>(org, revision, "rules"),
        ]);
      const playlist = playlists.get(body.playlistId);
      if (!displays.has(id) || !playlist || !workspace || workspace.id !== org)
        throw new ApiError(404, "not_found", "Display or playlist not found");
      if (mode === "override") {
        const items = await content.read<ContentRows["playlist-items"]>(
          org,
          revision,
          "playlist-items",
          playlist.id,
        );
        const assets = await content.readIds<ContentRows["assets"]>(
          org,
          revision,
          "assets",
          items.map(({ mediaAssetId }) => mediaAssetId),
        );
        if (![...assets.values()].some(({ status }) => status === "ready"))
          throw new ApiError(
            400,
            "invalid_request",
            "Override playlist must contain playable media",
          );
      }
      let startAt: Date;
      let endAt: Date;
      try {
        startAt =
          "activateNow" in body && body.activateNow
            ? new Date()
            : localTimeToInstant(body.startLocal ?? "", workspace.timezone);
        endAt = localTimeToInstant(body.endLocal, workspace.timezone);
      } catch {
        throw new ApiError(
          400,
          "invalid_request",
          mode === "override"
            ? "Invalid local override time"
            : "Invalid local schedule time",
        );
      }
      const schedule = {
        id: randomUUID(),
        organizationId: org,
        ...validateRecurrence(body, startAt, endAt, workspace.timezone),
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        timezone: workspace.timezone,
        recurrenceUntil: null,
      };
      const assignment: Assignment = {
        id: randomUUID(),
        displayId: id,
        playlistId: playlist.id,
        scheduleRuleId: schedule.id,
        mode,
        position: "position" in body ? body.position : 0,
        priority: "priority" in body ? body.priority : 0,
        enabled: true,
        createdAt: new Date().toISOString(),
      };
      await content.publish(org, revision, {
        assignments: [...assignments, assignment],
        rules: [...rules, schedule],
      });
      return context.json(
        {
          assignment: { ...assignment, schedule, playlistName: playlist.name },
        },
        201,
      );
    });

    app.delete(
      `/admin/displays/:id/${suffix}/:assignmentId`,
      async (context) => {
        const {
          membership: { organizationId: org },
        } = getAdmin(context);
        const { display, revision } = await displayAt(
          org,
          context.req.param("id"),
        );
        const assignments = await content.read<Assignment>(
          org,
          revision,
          "assignments",
        );
        const target = assignments.find(
          (assignment) =>
            assignment.id === context.req.param("assignmentId") &&
            assignment.displayId === display.id &&
            assignment.mode === mode,
        );
        if (!target)
          throw new ApiError(
            404,
            "not_found",
            mode === "override"
              ? "Override not found"
              : "Scheduled assignment not found",
          );
        const rules = await content.read<Schedule>(org, revision, "rules");
        await content.publish(org, revision, {
          assignments: assignments.filter(({ id }) => id !== target.id),
          rules: rules.filter(({ id }) => id !== target.scheduleRuleId),
        });
        return context.json({ deleted: true });
      },
    );
  }

  app.get("/admin/displays/:id/preview", async (context) => {
    const {
      membership: { organizationId: org },
    } = getAdmin(context);
    const id = context.req.param("id");
    await displayAt(org, id);
    const workspace = await identity.workspace();
    if (!workspace || workspace.id !== org) throw missingDisplay();
    let at: Date;
    try {
      at = localTimeToInstant(
        context.req.query("atLocal") ?? "",
        workspace.timezone,
      );
    } catch {
      throw new ApiError(
        400,
        "invalid_request",
        "Preview requires a valid local timestamp",
      );
    }
    const manifest = await player.preview(
      { organizationId: org, displayId: id },
      at,
    );
    if (!manifest) throw missingDisplay();
    return context.json(manifest);
  });

  app.put("/admin/displays/:id/always", async (context) => {
    const {
      membership: { organizationId: org },
    } = getAdmin(context);
    const { playlistIds } = await parseJsonBody(context, alwaysSchema);
    const { display, revision } = await displayAt(org, context.req.param("id"));
    const playlists = await content.readIds<ContentRows["playlists"]>(
      org,
      revision,
      "playlists",
      playlistIds,
    );
    if (playlistIds.length !== playlists.size)
      throw new ApiError(
        400,
        "invalid_request",
        "All assigned playlists must belong to this workspace",
      );
    const assignments = await content.read<Assignment>(
      org,
      revision,
      "assignments",
    );
    const now = new Date().toISOString();
    const added: Assignment[] = playlistIds.map((playlistId, position) => ({
      id: randomUUID(),
      displayId: display.id,
      playlistId,
      position,
      mode: "always",
      scheduleRuleId: null,
      priority: 0,
      enabled: true,
      createdAt: now,
    }));
    await content.publish(org, revision, {
      assignments: [
        ...assignments.filter(
          (row) => row.displayId !== display.id || row.mode !== "always",
        ),
        ...added,
      ],
    });
    return context.json({ updated: true });
  });
};
