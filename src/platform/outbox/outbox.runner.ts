import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import { logger as defaultLogger, runWithCorrelationContext } from "../logging/logger.js";
import type { OutboxJobDocument } from "./outbox.model.js";
import { outboxRepository } from "./outbox.repository.js";

export type OutboxJobHandler = (job: OutboxJobDocument) => Promise<void>;

export interface OutboxRunnerOptions {
  workerId?: string;
  pollIntervalMs?: number;
  lockTimeoutMs?: number;
  staleLockCheckIntervalMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  logger?: Logger;
}

const DEFAULT_BASE_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;

export function computeOutboxBackoffMs(
  attempt: number,
  baseBackoffMs: number = DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs: number = DEFAULT_MAX_BACKOFF_MS,
): number {
  const exponential = Math.min(maxBackoffMs, baseBackoffMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exponential * 0.25)));
  return exponential + jitter;
}

export class OutboxRunner {
  private readonly workerId: string;
  private readonly pollIntervalMs: number;
  private readonly lockTimeoutMs: number;
  private readonly staleLockCheckIntervalMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly log: Logger;
  private readonly handlers = new Map<string, OutboxJobHandler>();

  private pollTimer: NodeJS.Timeout | null = null;
  private staleLockTimer: NodeJS.Timeout | null = null;
  private running = false;
  private activeProcessing: Promise<void> | null = null;

  constructor(options: OutboxRunnerOptions = {}) {
    this.workerId = options.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.lockTimeoutMs = options.lockTimeoutMs ?? 60_000;
    this.staleLockCheckIntervalMs = options.staleLockCheckIntervalMs ?? 30_000;
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.log = options.logger ?? defaultLogger;
  }

  registerHandler(jobType: string, handler: OutboxJobHandler): void {
    this.handlers.set(jobType, handler);
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.log.info(
      {
        workerId: this.workerId,
        pollIntervalMs: this.pollIntervalMs,
        lockTimeoutMs: this.lockTimeoutMs,
      },
      "Outbox runner started",
    );

    this.scheduleNextPoll();

    this.staleLockTimer = setInterval(() => {
      void this.reclaimStaleLocks();
    }, this.staleLockCheckIntervalMs);
  }

  async stop(): Promise<void> {
    if (!this.running) {
      return;
    }
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.staleLockTimer) {
      clearInterval(this.staleLockTimer);
      this.staleLockTimer = null;
    }
    if (this.activeProcessing) {
      await this.activeProcessing;
    }
    this.log.info({ workerId: this.workerId }, "Outbox runner stopped");
  }

  async reclaimStaleLocks(now: Date = new Date()): Promise<number> {
    try {
      const reclaimed = await outboxRepository.reclaimStaleLocks(this.lockTimeoutMs, now);
      if (reclaimed > 0) {
        this.log.warn(
          { workerId: this.workerId, reclaimedCount: reclaimed },
          "Reclaimed stale outbox job locks",
        );
      }
      return reclaimed;
    } catch (err: unknown) {
      this.log.error({ err, workerId: this.workerId }, "Error reclaiming stale outbox locks");
      return 0;
    }
  }

  /**
   * Claims and processes at most one due outbox job.
   * Returns true if a job was claimed and processed, false if queue had no due jobs.
   */
  async processNextJob(now: Date = new Date()): Promise<boolean> {
    const job = await outboxRepository.claimNextDueJob(this.workerId, now);
    if (!job) {
      return false;
    }

    const jobId = job._id.toString();
    const ctx = job.correlationContext;
    const restoredContext = {
      ...(ctx?.requestId ? { requestId: ctx.requestId } : {}),
      ...(ctx?.merchantId ? { merchantId: ctx.merchantId } : {}),
      ...(ctx?.branchId ? { branchId: ctx.branchId } : {}),
      ...(ctx?.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
      jobId,
    };

    await runWithCorrelationContext(restoredContext, async () => {
      const handler = this.handlers.get(job.type);
      if (!handler) {
        const message = `No outbox handler registered for job type "${job.type}"`;
        const nextAttempts = job.attempts + 1;
        const backoffMs = computeOutboxBackoffMs(
          nextAttempts,
          this.baseBackoffMs,
          this.maxBackoffMs,
        );
        const nextStatus = await outboxRepository.markFailedOrDeadLetter(
          job._id,
          this.workerId,
          nextAttempts,
          job.maxAttempts,
          message,
          new Date(now.getTime() + backoffMs),
        );
        this.log.error({ jobType: job.type, nextStatus }, message);
        return;
      }

      try {
        await handler(job);
        const updated = await outboxRepository.markCompleted(job._id, this.workerId, now);
        if (updated) {
          this.log.info({ jobType: job.type }, "Outbox job completed");
        } else {
          this.log.warn(
            { jobType: job.type, workerId: this.workerId },
            "Outbox job lock was lost before completion could be recorded",
          );
        }
      } catch (err: unknown) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        const nextAttempts = job.attempts + 1;
        const backoffMs = computeOutboxBackoffMs(
          nextAttempts,
          this.baseBackoffMs,
          this.maxBackoffMs,
        );
        const nextRunAt = new Date(now.getTime() + backoffMs);
        const nextStatus = await outboxRepository.markFailedOrDeadLetter(
          job._id,
          this.workerId,
          nextAttempts,
          job.maxAttempts,
          errorMessage,
          nextRunAt,
        );
        this.log.warn(
          {
            err,
            jobType: job.type,
            attempts: nextAttempts,
            maxAttempts: job.maxAttempts,
            nextStatus,
          },
          nextStatus === "dead_letter"
            ? "Outbox job moved to dead_letter after max attempts"
            : nextStatus === "lock_lost"
              ? "Outbox job failed after lock was lost to another worker"
              : "Outbox job failed; scheduled for retry",
        );
      }
    });

    return true;
  }

  private scheduleNextPoll(): void {
    if (!this.running) {
      return;
    }
    this.pollTimer = setTimeout(() => {
      const run = this.pollLoop().finally(() => {
        this.activeProcessing = null;
        this.scheduleNextPoll();
      });
      this.activeProcessing = run;
    }, this.pollIntervalMs);
  }

  private async pollLoop(): Promise<void> {
    try {
      while (this.running) {
        const processed = await this.processNextJob();
        if (!processed) {
          break;
        }
      }
    } catch (err: unknown) {
      this.log.error({ err, workerId: this.workerId }, "Unexpected error in outbox poll loop");
    }
  }
}
