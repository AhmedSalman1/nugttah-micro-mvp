import mongoose, { type ClientSession } from "mongoose";
import { logger } from "../logging/logger.js";

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_DELAY_MS = 25;

const TRANSIENT_LABELS = new Set(["TransientTransactionError", "UnknownTransactionCommitResult"]);

export interface TransactionRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  startSession?: () => Promise<ClientSession>;
  sleep?: (ms: number) => Promise<void>;
}

export function isTransientTransactionError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }

  const candidate = err as {
    code?: unknown;
    errorLabels?: unknown;
    hasErrorLabel?: (label: string) => boolean;
  };

  if (typeof candidate.hasErrorLabel === "function") {
    for (const label of TRANSIENT_LABELS) {
      if (candidate.hasErrorLabel(label)) {
        return true;
      }
    }
  }

  if (Array.isArray(candidate.errorLabels)) {
    for (const label of candidate.errorLabels) {
      if (typeof label === "string" && TRANSIENT_LABELS.has(label)) {
        return true;
      }
    }
  }

  // MongoDB WriteConflict error code
  return candidate.code === 112;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function computeBackoffDelayMs(attempt: number, baseDelayMs: number): number {
  const exponential = baseDelayMs * 2 ** (attempt - 1);
  const jitterFactor = 0.75 + Math.random() * 0.5;
  return Math.round(exponential * jitterFactor);
}

export async function withTransactionRetry<T>(
  work: (session: ClientSession) => Promise<T>,
  options: TransactionRetryOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const createSession = options.startSession ?? (() => mongoose.startSession());
  const sleep = options.sleep ?? defaultSleep;

  const session = await createSession();

  try {
    let attempt = 0;

    while (attempt < maxAttempts) {
      attempt += 1;
      try {
        session.startTransaction({
          readConcern: { level: "snapshot" },
          writeConcern: { w: "majority" },
          readPreference: "primary",
        });

        const result = await work(session);
        await session.commitTransaction();
        return result;
      } catch (err) {
        if (session.inTransaction()) {
          try {
            await session.abortTransaction();
          } catch (abortErr) {
            logger.warn({ err: abortErr }, "Failed to abort MongoDB transaction cleanly");
          }
        }

        if (isTransientTransactionError(err) && attempt < maxAttempts) {
          const delayMs = computeBackoffDelayMs(attempt, baseDelayMs);
          logger.warn(
            { attempt, maxAttempts, delayMs },
            "Transient MongoDB transaction error; retrying",
          );
          await sleep(delayMs);
          continue;
        }

        throw err;
      }
    }

    throw new Error("Transaction retry loop exhausted unexpectedly");
  } finally {
    await session.endSession();
  }
}
