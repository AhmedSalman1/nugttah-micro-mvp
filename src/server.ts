import type { Server } from "node:http";
import { createApp } from "./app.js";
import { getEnv } from "./platform/config/env.js";
import { connectMongo, disconnectMongo } from "./platform/database/mongo.client.js";
import { logger } from "./platform/logging/logger.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function startServer(): Promise<void> {
  const env = getEnv();

  await connectMongo(env.MONGODB_URI, env.NODE_ENV);

  const app = createApp({ logger });
  const server: Server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, nodeEnv: env.NODE_ENV }, "Nugttah API server started");
  });

  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, "Received shutdown signal; closing API server");

    const forceExitTimer = setTimeout(() => {
      logger.error("Graceful shutdown timed out; forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    server.close((closeErr) => {
      if (closeErr) {
        logger.error({ err: closeErr }, "Error while closing HTTP server");
      }

      void disconnectMongo()
        .then(() => {
          clearTimeout(forceExitTimer);
          logger.info("API server shutdown complete");
          process.exit(closeErr ? 1 : 0);
        })
        .catch((dbErr: unknown) => {
          clearTimeout(forceExitTimer);
          logger.error({ err: dbErr }, "Error while disconnecting MongoDB");
          process.exit(1);
        });
    });

    server.closeIdleConnections();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startServer().catch((err: unknown) => {
  logger.fatal({ err }, "Failed to start Nugttah API server");
  process.exit(1);
});
