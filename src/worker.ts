import { ORDER_CREATED_OUTBOX_TYPE } from "./modules/orders/index.js";
import { WalletHoldSweeper } from "./modules/wallet-ledger/index.js";
import { getEnv } from "./platform/config/env.js";
import { connectMongo, disconnectMongo } from "./platform/database/mongo.client.js";
import { logger } from "./platform/logging/logger.js";
import { OutboxRunner } from "./platform/outbox/outbox.runner.js";

async function startWorker(): Promise<void> {
  const env = getEnv();

  await connectMongo(env.MONGODB_URI, env.NODE_ENV);

  const outboxRunner = new OutboxRunner({
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    lockTimeoutMs: env.OUTBOX_LOCK_TIMEOUT_MS,
    staleLockCheckIntervalMs: env.OUTBOX_STALE_LOCK_CHECK_MS,
    logger,
  });

  const holdSweeper = new WalletHoldSweeper({
    intervalMs: env.HOLD_SWEEPER_INTERVAL_MS,
    batchSize: env.HOLD_SWEEPER_BATCH_SIZE,
    logger,
  });

  // Lightweight structured-logging handler for order.created until wiser-analytics (T006) extends it.
  outboxRunner.registerHandler(ORDER_CREATED_OUTBOX_TYPE, (job) => {
    logger.info(
      {
        jobId: job._id.toString(),
        jobType: job.type,
        merchantId: job.merchantId?.toString() ?? null,
        orderId: job.payload["orderId"],
        externalOrderId: job.payload["externalOrderId"],
        branchId: job.payload["branchId"],
        currency: job.payload["currency"],
        netPaidMinor: job.payload["netPaidMinor"],
        cashbackEarnedMinor: job.payload["cashbackEarnedMinor"],
      },
      "Processed order.created outbox event",
    );
    return Promise.resolve();
  });

  outboxRunner.start();
  holdSweeper.start();

  logger.info({ nodeEnv: env.NODE_ENV }, "Nugttah background worker started");

  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, "Received shutdown signal; stopping background worker");

    void Promise.all([outboxRunner.stop(), holdSweeper.stop()])
      .then(() => disconnectMongo())
      .then(() => {
        logger.info("Background worker shutdown complete");
        process.exit(0);
      })
      .catch((err: unknown) => {
        logger.error({ err }, "Error during background worker shutdown");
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
