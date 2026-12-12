import { createLocalAuth } from "../auth/localAuth";
import type { AppDependencies } from "../auth/routes";
import { createDatabase } from "../db/client";
import type { AppConfig } from "./env";
import { createRuntimeServices } from "./services";

/** Instantiates infrastructure adapters from validated configuration. */
export const createRuntime = (
  config: AppConfig,
): { dependencies: AppDependencies; close: () => Promise<void> } => {
  const connection = createDatabase(config.DATABASE_URL);
  const services = createRuntimeServices(config, (secret) =>
    createLocalAuth(connection.db, secret),
  );
  return {
    dependencies: {
      db: connection.db,
      ...services,
      maintenance: config.MAINTENANCE_MODE === "on",
      publicWebUrl: config.PUBLIC_WEB_URL,
      sessionEncryptionKey: config.SESSION_ENCRYPTION_KEY,
      initialOwnerEmail: config.INITIAL_OWNER_EMAIL,
      maxImageBytes: config.MAX_IMAGE_MB * 1024 * 1024,
      maxVideoBytes: config.MAX_VIDEO_MB * 1024 * 1024,
    },
    close: connection.close,
  };
};
