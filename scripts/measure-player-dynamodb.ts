import { createHash } from "node:crypto";
import { createDynamoContent } from "../apps/api/src/dynamo/content";
import { createDynamoIdentity } from "../apps/api/src/dynamo/identity";
import { createDynamoPlayer } from "../apps/api/src/dynamo/player";
import { withDynamoTable } from "../tests/helpers/dynamoTable";

await withDynamoTable(async (table) => {
  const content = createDynamoContent(table);
  const identity = createDynamoIdentity(table);
  const user = await identity.createUser({
    subject: "fixture",
    email: "fixture@example.com",
  });
  const org = await identity.bootstrap(
    { name: "Fixture", timezone: "UTC" },
    user.id,
  );
  const token = "fixture-player";
  const hash = createHash("sha256").update(token).digest("hex");
  const at = new Date();
  const player = createDynamoPlayer(table, content, identity, {
    publicUrl: (key) => `https://media.example/${key}`,
  });
  await player.claimToken(hash, {
    organizationId: org.id,
    displayId: "fixture",
  });
  const asset = (id: string) => ({
    id,
    status: "ready",
    kind: "image",
    objectKey: `${org.id}/${id}`,
    thumbnailKey: null,
  });
  const item = (
    position: number,
    playlistId: string,
    mediaAssetId: string,
  ) => ({
    id: `${playlistId}-${position}`,
    playlistId,
    mediaAssetId,
    position,
    imageDurationMs: 8000,
    videoMode: null,
    repeatDurationMs: null,
  });
  await content.publish(org.id, await content.revision(org.id), {
    displays: [
      {
        id: "fixture",
        name: "Fixture",
        organizationId: org.id,
        playerTokenHash: hash,
      },
    ],
    assignments: [
      {
        id: "always",
        displayId: "fixture",
        playlistId: "playing",
        enabled: true,
        position: 0,
        mode: "always",
        priority: 0,
        createdAt: at.toISOString(),
      },
    ],
  });

  let measure = false;
  let reads = 0;
  let writes = 0;
  table.document.middlewareStack.add(
    (next, context) => async (args) => {
      if (!measure) return next(args);
      const result = await next({
        ...args,
        input: { ...(args.input as object), ReturnConsumedCapacity: "TOTAL" },
      });
      const value = (
        result.output as {
          ConsumedCapacity?:
            | { CapacityUnits?: number }
            | { CapacityUnits?: number }[];
        }
      ).ConsumedCapacity;
      const units = (Array.isArray(value) ? value : [value]).reduce(
        (sum, part) => sum + (part?.CapacityUnits ?? 0),
        0,
      );
      if (context.commandName?.startsWith("Update")) writes += units;
      else reads += units;
      return result;
    },
    { name: "capacityReport", step: "initialize" },
  );

  const sample = async (run: () => Promise<unknown>) => {
    let readTotal = 0;
    let writeTotal = 0;
    const latency: number[] = [];
    await run();
    for (let attempt = 0; attempt < 20; attempt++) {
      reads = 0;
      writes = 0;
      measure = true;
      const started = performance.now();
      try {
        await run();
      } finally {
        measure = false;
      }
      latency.push(performance.now() - started);
      readTotal += reads;
      writeTotal += writes;
    }
    latency.sort((a, b) => a - b);
    return {
      readUnits: readTotal / 20,
      writeUnits: writeTotal / 20,
      p95Ms: Math.round(latency[18] ?? 0),
    };
  };

  for (const playing of [1, 25, 500]) {
    await content.publish(org.id, await content.revision(org.id), {
      assets: [
        ...Array.from({ length: playing }, (_, i) => asset(`playing-${i}`)),
        ...Array.from({ length: 500 }, (_, i) => asset(`unused-${i}`)),
      ],
      "playlist-items": [
        ...Array.from({ length: playing }, (_, i) =>
          item(i, "playing", `playing-${i}`),
        ),
        ...Array.from({ length: 500 }, (_, i) =>
          item(i, "unused", `unused-${i}`),
        ),
      ],
    });
    console.log(
      JSON.stringify({
        playing,
        manifest: await sample(() => player.manifest(token, at)),
        heartbeat: await sample(() =>
          player.heartbeat(token, async () => ({ health: "playing" })),
        ),
      }),
    );
  }
});
