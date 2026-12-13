import { getEnv } from "./platform/config/env.js";
import { connectMongo, disconnectMongo } from "./platform/database/mongo.client.js";
import { logger, runWithCorrelationContext } from "./platform/logging/logger.js";

const HEARTBEAT_INTERVAL_MS = 30_000;

async function startWorker(): Promise<void> {
  const env = getEnv();

  await connectMongo(env.MONGODB_URI, env.NODE_ENV);

  logger.info({ nodeEnv: env.NODE_ENV }, "Nugttah background worker started");

  const heartbeatTimer = setInterval(() => {
    runWithCorrelationContext({ jobId: "worker-heartbeat" }, () => {
      logger.debug("Background worker heartbeat");
    });
  }, HEARTBEAT_INTERVAL_MS);

  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, "Received shutdown signal; stopping background worker");
    clearInterval(heartbeatTimer);

    void disconnectMongo()
      .then(() => {
        logger.info("Background worker shutdown complete");
        process.exit(0);
      })
      .catch((dbErr: unknown) => {
        logger.error({ err: dbErr }, "Error while disconnecting MongoDB in worker");
        process.exit(1);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startWorker().catch((err: unknown) => {
  logger.fatal({ err }, "Failed to start Nugttah background worker");
  process.exit(1);
});
