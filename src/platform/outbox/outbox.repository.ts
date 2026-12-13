import { type ClientSession, Types } from "mongoose";
import { getCorrelationContext, type CorrelationContext } from "../logging/logger.js";
import { OutboxJobModel, type OutboxJobDocument } from "./outbox.model.js";

export interface EnqueueOutboxJobInput {
  merchantId?: Types.ObjectId | string;
  type: string;
  payload: Record<string, unknown>;
  maxAttempts?: number;
  nextRunAt?: Date;
  correlationContext?: CorrelationContext;
}

export const outboxRepository = {
  async enqueue(input: EnqueueOutboxJobInput, session?: ClientSession): Promise<OutboxJobDocument> {
    const activeContext = getCorrelationContext();
    const correlationContext: CorrelationContext = {
      ...activeContext,
      ...input.correlationContext,
    };

    const merchantObjectId =
      typeof input.merchantId === "string"
        ? new Types.ObjectId(input.merchantId)
        : input.merchantId;

    const docs = await OutboxJobModel.create(
      [
        {
          merchantId: merchantObjectId,
          type: input.type,
          payload: input.payload,
          status: "pending",
          attempts: 0,
          maxAttempts: input.maxAttempts ?? 5,
          nextRunAt: input.nextRunAt ?? new Date(),
          correlationContext,
        },
      ],
      session ? { session } : undefined,
    );

    const created = docs[0];
    if (!created) {
      throw new Error("Failed to create outbox job document");
    }
    return created;
  },

  async claimNextDueJob(
    workerId: string,
    now: Date = new Date(),
  ): Promise<OutboxJobDocument | null> {
    return OutboxJobModel.findOneAndUpdate(
      {
        status: "pending",
        nextRunAt: { $lte: now },
      },
      {
        $set: {
          status: "processing",
          lockedAt: now,
          workerId,
        },
      },
      {
        sort: { nextRunAt: 1 },
        new: true,
      },
    ).exec();
  },

  async markCompleted(
    jobId: Types.ObjectId | string,
    workerId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const result = await OutboxJobModel.updateOne(
      { _id: jobId, status: "processing", workerId },
      {
        $set: {
          status: "completed",
          completedAt: now,
        },
        $unset: {
          lockedAt: 1,
          workerId: 1,
        },
      },
    ).exec();

    return result.modifiedCount === 1;
  },

  async markFailedOrDeadLetter(
    jobId: Types.ObjectId | string,
    workerId: string,
    nextAttempts: number,
    maxAttempts: number,
    errorMessage: string,
    nextRunAt: Date,
  ): Promise<"pending" | "dead_letter" | "lock_lost"> {
    const isDeadLetter = nextAttempts >= maxAttempts;
    const nextStatus = isDeadLetter ? "dead_letter" : "pending";

    const result = await OutboxJobModel.updateOne(
      { _id: jobId, status: "processing", workerId },
      {
        $set: {
          status: nextStatus,
          attempts: nextAttempts,
          lastError: errorMessage.slice(0, 2000),
          ...(isDeadLetter ? {} : { nextRunAt }),
        },
        $unset: {
          lockedAt: 1,
          workerId: 1,
        },
      },
    ).exec();

    if (result.modifiedCount === 0) {
      return "lock_lost";
    }

    return nextStatus;
  },

  async reclaimStaleLocks(lockTimeoutMs: number, now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - lockTimeoutMs);
    const result = await OutboxJobModel.updateMany(
      {
        status: "processing",
        lockedAt: { $lte: cutoff },
      },
      {
        $set: {
          status: "pending",
          nextRunAt: now,
        },
        $unset: {
          lockedAt: 1,
          workerId: 1,
        },
      },
    ).exec();

    return result.modifiedCount;
  },
};
