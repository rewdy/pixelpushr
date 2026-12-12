import type { PlayerManifest } from "@pixelpushr/contracts/manifest";
import type { Hono } from "hono";
import { z } from "zod";
import { ApiError } from "../http/errors";
import { parseJsonBody } from "../http/validation";

const heartbeatSchema = z.object({
  health: z.enum(["playing", "empty", "error"]),
  itemId: z.string().nullable().optional(),
});

export type Heartbeat = z.infer<typeof heartbeatSchema>;
type PlayerRepository = {
  manifest: (token: string) => Promise<PlayerManifest | undefined>;
  heartbeat: (
    token: string,
    readHealth: () => Promise<Heartbeat>,
  ) => Promise<boolean>;
};

/** Registers the existing player endpoints against the selected persistence adapter. */
export const registerPlayerRoutes = (app: Hono, player: PlayerRepository) => {
  app.get("/player/:token/manifest", async (context) => {
    const manifest = await player.manifest(context.req.param("token"));
    if (!manifest) throw new ApiError(404, "not_found", "Display not found");
    context.header("cache-control", "no-store");
    return context.json(manifest);
  });
  app.post("/player/:token/heartbeat", async (context) => {
    if (
      !(await player.heartbeat(context.req.param("token"), () =>
        parseJsonBody(context, heartbeatSchema),
      ))
    )
      throw new ApiError(404, "not_found", "Display not found");
    return context.json({ received: true });
  });
};
