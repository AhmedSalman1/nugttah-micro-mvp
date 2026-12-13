import { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectMongo, disconnectMongo } from "../../src/platform/database/mongo.client.js";
import { withTransactionRetry } from "../../src/platform/database/transaction.helper.js";
import {
  createLogger,
  getCorrelationContext,
  runWithCorrelationContext,
} from "../../src/platform/logging/logger.js";
import { OutboxJobModel } from "../../src/platform/outbox/outbox.model.js";
import { outboxRepository } from "../../src/platform/outbox/outbox.repository.js";
import { OutboxRunner } from "../../src/platform/outbox/outbox.runner.js";

const TEST_MONGODB_URI =
  process.env["MONGODB_TEST_URI"] ??
  "mongodb://localhost:27017/nugttah_test?replicaSet=rs0&directConnection=true";

const silentLogger = createLogger({ level: "silent", pretty: false });

interface ExplainPlan {
  queryPlanner?: {
    winningPlan?: unknown;
  };
}

function planUsesIndexScan(plan: unknown): boolean {
  const serialized = JSON.stringify(plan);
  return serialized.includes('"IXSCAN"') && !serialized.includes('"COLLSCAN"');
}

describe("T002 Integration: MongoDB Transactional Outbox & Worker Runner", () => {
  beforeAll(async () => {
    await connectMongo(TEST_MONGODB_URI, "test");
    await OutboxJobModel.createCollection();
    await OutboxJobModel.syncIndexes();
  });

  beforeEach(async () => {
    await OutboxJobModel.deleteMany({});
  });

  afterAll(async () => {
    await OutboxJobModel.deleteMany({});
    await disconnectMongo();
  });

  it("enqueues outbox jobs atomically inside ACID transactions and rolls back on abort", async () => {
    const merchantId = new Types.ObjectId();

    await runWithCorrelationContext(
      { requestId: "req-tx-1", merchantId: merchantId.toString(), idempotencyKey: "idem-1" },
      async () => {
        await withTransactionRetry(async (session) => {
          await outboxRepository.enqueue(
            {
              merchantId,
              type: "order.created",
              payload: { orderId: "ord-1" },
            },
            session,
          );
        });
      },
    );

    const committed = await OutboxJobModel.findOne({ type: "order.created" }).exec();
    expect(committed).not.toBeNull();
    expect(committed?.status).toBe("pending");
    expect(committed?.correlationContext).toMatchObject({
      requestId: "req-tx-1",
      merchantId: merchantId.toString(),
      idempotencyKey: "idem-1",
    });

    await expect(
      withTransactionRetry(async (session) => {
        await outboxRepository.enqueue(
          {
            merchantId,
            type: "order.rolled_back",
            payload: { orderId: "ord-2" },
          },
          session,
        );
        throw new Error("Simulated domain failure");
      }),
    ).rejects.toThrow("Simulated domain failure");

    const rolledBack = await OutboxJobModel.findOne({ type: "order.rolled_back" }).exec();
    expect(rolledBack).toBeNull();
  });

  it("claims each due job at most once across concurrent workers", async () => {
    await outboxRepository.enqueue({
      type: "concurrent.test",
      payload: { seq: 1 },
    });

    const [claimA, claimB, claimC] = await Promise.all([
      outboxRepository.claimNextDueJob("worker-a"),
      outboxRepository.claimNextDueJob("worker-b"),
      outboxRepository.claimNextDueJob("worker-c"),
    ]);

    const winners = [claimA, claimB, claimC].filter((doc) => doc !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.status).toBe("processing");
  });

  it("restores correlation context on execution, retries with backoff, transitions to dead_letter, and reclaims stale locks", async () => {
    const runner = new OutboxRunner({
      workerId: "test-worker-1",
      baseBackoffMs: 10,
      maxBackoffMs: 50,
      lockTimeoutMs: 5000,
      logger: silentLogger,
    });

    let observedContext: Record<string, string | undefined> | undefined;
    runner.registerHandler("ok.job", () => {
      observedContext = { ...getCorrelationContext() };
      return Promise.resolve();
    });

    const okJob = await outboxRepository.enqueue({
      type: "ok.job",
      payload: { hello: "world" },
      correlationContext: { requestId: "req-restore-99", merchantId: "m-99" },
    });

    expect(await runner.processNextJob()).toBe(true);
    expect(observedContext).toMatchObject({
      requestId: "req-restore-99",
      merchantId: "m-99",
      jobId: okJob._id.toString(),
    });

    const completedJob = await OutboxJobModel.findById(okJob._id).exec();
    expect(completedJob?.status).toBe("completed");
    expect(completedJob?.completedAt).toBeInstanceOf(Date);

    // Failing job retries then transitions to dead_letter after maxAttempts=2
    runner.registerHandler("fail.job", () => {
      return Promise.reject(new Error("downstream timeout"));
    });

    const failJob = await outboxRepository.enqueue({
      type: "fail.job",
      payload: {},
      maxAttempts: 2,
    });

    expect(await runner.processNextJob()).toBe(true);
    const afterAttempt1 = await OutboxJobModel.findById(failJob._id).exec();
    expect(afterAttempt1?.status).toBe("pending");
    expect(afterAttempt1?.attempts).toBe(1);
    expect(afterAttempt1?.lastError).toContain("downstream timeout");

    // Process 2nd attempt once nextRunAt passes
    const futureNow = new Date((afterAttempt1?.nextRunAt.getTime() ?? Date.now()) + 1000);
    expect(await runner.processNextJob(futureNow)).toBe(true);
    const afterAttempt2 = await OutboxJobModel.findById(failJob._id).exec();
    expect(afterAttempt2?.status).toBe("dead_letter");
    expect(afterAttempt2?.attempts).toBe(2);
    expect(afterAttempt2?.lastError).toContain("downstream timeout");

    // Stale-lock recovery reclaims crashed processing job
    const staleJob = await OutboxJobModel.create({
      type: "ok.job",
      payload: { recovered: true },
      status: "processing",
      attempts: 0,
      maxAttempts: 5,
      nextRunAt: new Date(Date.now() - 20_000),
      lockedAt: new Date(Date.now() - 20_000),
      workerId: "dead-worker",
      correlationContext: {},
    });

    const reclaimed = await runner.reclaimStaleLocks();
    expect(reclaimed).toBe(1);

    expect(await runner.processNextJob()).toBe(true);
    const recoveredJob = await OutboxJobModel.findById(staleJob._id).exec();
    expect(recoveredJob?.status).toBe("completed");
  });

  it("uses IXSCAN on outbox_jobs claim and stale-lock recovery queries", async () => {
    const claimExplain = (await OutboxJobModel.find({
      status: "pending",
      nextRunAt: { $lte: new Date() },
    })
      .sort({ nextRunAt: 1 })
      .explain("executionStats")) as unknown as ExplainPlan;
    expect(planUsesIndexScan(claimExplain.queryPlanner?.winningPlan)).toBe(true);

    const staleExplain = (await OutboxJobModel.find({
      status: "processing",
      lockedAt: { $lte: new Date() },
    }).explain("executionStats")) as unknown as ExplainPlan;
    expect(planUsesIndexScan(staleExplain.queryPlanner?.winningPlan)).toBe(true);
  });

  it("fences markCompleted and markFailedOrDeadLetter by workerId when lock is lost", async () => {
    const job = await outboxRepository.enqueue({
      type: "fenced.job",
      payload: { seq: 1 },
    });

    const claimed = await outboxRepository.claimNextDueJob("worker-b");
    expect(claimed?._id.toString()).toBe(job._id.toString());

    // Stale worker-a must not overwrite worker-b's active lock
    const staleComplete = await outboxRepository.markCompleted(job._id, "worker-a");
    expect(staleComplete).toBe(false);

    const staleFail = await outboxRepository.markFailedOrDeadLetter(
      job._id,
      "worker-a",
      1,
      5,
      "stale error",
      new Date(Date.now() + 1000),
    );
    expect(staleFail).toBe("lock_lost");

    const stillOwned = await OutboxJobModel.findById(job._id).exec();
    expect(stillOwned?.status).toBe("processing");
    expect(stillOwned?.workerId).toBe("worker-b");

    // Current owner worker-b succeeds
    const ownerComplete = await outboxRepository.markCompleted(job._id, "worker-b");
    expect(ownerComplete).toBe(true);
  });
});
