import type { HealthResponse } from "@pixelpushr/contracts/health";
import { Hono } from "hono";
import type { LocalMediaStorage } from "../media/localStorage";
import type { MediaStorage } from "../media/storage";
import { ApiError, handleError } from "./errors";

/** Creates a service with consistent logging, health and maintenance behavior. */
export const createHttpApp = (
  health?: () => Promise<void>,
  maintenance = false,
) => {
  const app = new Hono();
  app.onError(handleError);
  app.use("*", async (context, next) => {
    const startedAt = performance.now();
    await next();
    console.info(
      JSON.stringify({
        level: "info",
        event: "http_request",
        method: context.req.method,
        status: context.res.status,
        durationMs: Math.round(performance.now() - startedAt),
      }),
    );
  });
  app.get("/health", async (context) => {
    if (health) {
      try {
        await health();
      } catch (error) {
        console.error(
          JSON.stringify({
            level: "error",
            event: "database_health_failure",
            errorType: error instanceof Error ? error.name : "UnknownError",
          }),
        );
        return context.json(
          { status: "unavailable", service: "api", dependency: "database" },
          503,
        );
      }
    }
    return context.json<HealthResponse>({ status: "ok", service: "api" });
  });
  if (maintenance) {
    app.use("*", async (context, next) => {
      if (
        context.req.method === "GET" &&
        (/^\/player\/[^/]+\/manifest$/.test(context.req.path) ||
          context.req.path.startsWith("/local-media/"))
      )
        return next();
      context.header("cache-control", "no-store");
      context.header("retry-after", "30");
      return context.json(
        {
          error: {
            code: "internal_error",
            message: "Maintenance in progress. Try again shortly.",
          },
        },
        503,
      );
    });
  }
  return app;
};

/** Registers the local storage adapter's browser upload and playback URLs. */
export const registerLocalMedia = (app: Hono, media?: MediaStorage) => {
  if (media?.kind === "local") {
    const storage = media as LocalMediaStorage;
    app.put("/local-media/:organization/:asset", async (context) => {
      const key = `${context.req.param("organization")}/${context.req.param("asset")}`;
      const expires = context.req.query("expires") ?? "";
      const signature = context.req.query("signature") ?? "";
      const mimeType = context.req.header("content-type") ?? "";
      if (!storage.validUpload(key, mimeType, expires, signature))
        throw new ApiError(
          403,
          "forbidden",
          "Upload URL is invalid or expired",
        );
      await storage.writeUpload(key, mimeType, context.req.raw);
      return context.json({ uploaded: true });
    });
    app.get("/local-media/:organization/:asset", async (context) => {
      const key = `${context.req.param("organization")}/${context.req.param("asset")}`;
      const response = await storage.serve(key);
      if (!response) throw new ApiError(404, "not_found", "Media not found");
      return response;
    });
  }
};
