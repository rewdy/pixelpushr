import { sql } from "drizzle-orm";
import { createPgIdentity } from "./auth/pgIdentity";
import { type AppDependencies, registerAuthRoutes } from "./auth/routes";
import { createSessions } from "./auth/sessions";
import { registerDisplayRoutes } from "./displays/routes";
import { createHttpApp, registerLocalMedia } from "./http/app";
import { registerMediaRoutes } from "./media/routes";
import { registerPlaylistRoutes } from "./playlists/routes";

/** Creates the HTTP application for local and Lambda runtimes. */
export const createApp = (dependencies?: AppDependencies) => {
  const app = createHttpApp(
    dependencies &&
      (async () => {
        await dependencies.db.execute(sql`select 1`);
      }),
    dependencies?.maintenance,
  );
  if (dependencies) {
    const { db, auth, sessionEncryptionKey } = dependencies;
    const sqlSessions = createSessions(db, auth, sessionEncryptionKey);
    registerAuthRoutes(app, {
      ...dependencies,
      repository: createPgIdentity(db),
      sessions: {
        ...sqlSessions,
        async resolve(credential, verifiedEmail) {
          const { user, email } = await sqlSessions.resolve(
            credential,
            verifiedEmail,
          );
          return {
            user: { ...user, createdAt: user.createdAt.toISOString() },
            email,
          };
        },
      },
    });
    if (dependencies.storage) {
      registerMediaRoutes(app, {
        db: dependencies.db,
        storage: dependencies.storage,
        maxImageBytes: dependencies.maxImageBytes ?? 20 * 1024 * 1024,
        maxVideoBytes: dependencies.maxVideoBytes ?? 500 * 1024 * 1024,
      });
      registerPlaylistRoutes(app, {
        db: dependencies.db,
        storage: dependencies.storage,
      });
      registerDisplayRoutes(app, {
        db: dependencies.db,
        storage: dependencies.storage,
        publicWebUrl: dependencies.publicWebUrl,
      });
    }
    registerLocalMedia(app, dependencies.storage);
  }
  return app;
};
