import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import type { CorrelationContext } from "../logging/logger.js";

export const OUTBOX_JOB_STATUSES = ["pending", "processing", "completed", "dead_letter"] as const;
export type OutboxJobStatus = (typeof OUTBOX_JOB_STATUSES)[number];

export interface OutboxJobDocument extends Document<Types.ObjectId> {
  merchantId?: Types.ObjectId;
  type: string;
  payload: Record<string, unknown>;
  status: OutboxJobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: Date;
  lockedAt?: Date;
  workerId?: string;
  lastError?: string;
  correlationContext: CorrelationContext;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const correlationContextSchema = new Schema<CorrelationContext>(
  {
    requestId: { type: String, required: false },
    merchantId: { type: String, required: false },
    branchId: { type: String, required: false },
    idempotencyKey: { type: String, required: false },
    jobId: { type: String, required: false },
  },
  { _id: false },
);

const outboxJobSchema = new Schema<OutboxJobDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: false },
    type: { type: String, required: true, trim: true },
    payload: { type: Schema.Types.Mixed, required: true, default: {} },
    status: {
      type: String,
      enum: OUTBOX_JOB_STATUSES,
      required: true,
      default: "pending",
    },
    attempts: { type: Number, required: true, default: 0, min: 0 },
    maxAttempts: { type: Number, required: true, default: 5, min: 1 },
    nextRunAt: { type: Date, required: true, default: () => new Date() },
    lockedAt: { type: Date, required: false },
    workerId: { type: String, required: false },
    lastError: { type: String, required: false },
    correlationContext: {
      type: correlationContextSchema,
      required: true,
      default: () => ({}),
    },
    completedAt: { type: Date, required: false },
  },
  {
    collection: "outbox_jobs",
    timestamps: true,
    versionKey: false,
  },
);

// ESR index for atomic worker claim of due pending jobs (database.md §4.1)
outboxJobSchema.index({ status: 1, nextRunAt: 1 });

// Partial ESR index for stale-lock recovery of crashed processing jobs (database.md §4.1)
outboxJobSchema.index(
  { status: 1, lockedAt: 1 },
  { partialFilterExpression: { status: "processing" } },
);

// Partial TTL index auto-purging completed jobs after 7 days while retaining dead_letter indefinitely
outboxJobSchema.index(
  { completedAt: 1 },
  {
    expireAfterSeconds: 604_800,
    partialFilterExpression: { status: "completed" },
  },
);

export const OutboxJobModel: Model<OutboxJobDocument> =
  (mongoose.models["OutboxJob"] as Model<OutboxJobDocument> | undefined) ??
  mongoose.model<OutboxJobDocument>("OutboxJob", outboxJobSchema);
