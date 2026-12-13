import type { ClientSession } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import {
  isTransientTransactionError,
  withTransactionRetry,
} from "../../../src/platform/database/transaction.helper.js";
import { AppError } from "../../../src/platform/errors/app-error.js";

function createFakeSession() {
  let active = false;
  const startTransaction = vi.fn(() => {
    active = true;
  });
  const commitTransaction = vi.fn(() => {
    active = false;
    return Promise.resolve();
  });
  const abortTransaction = vi.fn(() => {
    active = false;
    return Promise.resolve();
  });
  const endSession = vi.fn(() => Promise.resolve());
  const inTransaction = vi.fn(() => active);

  const session = {
    startTransaction,
    commitTransaction,
    abortTransaction,
    endSession,
    inTransaction,
  } as unknown as ClientSession;

  return {
    session,
    startTransaction,
    commitTransaction,
    abortTransaction,
    endSession,
  };
}

describe("withTransactionRetry", () => {
  it("identifies TransientTransactionError, UnknownTransactionCommitResult, and WriteConflict", () => {
    expect(
      isTransientTransactionError({
        hasErrorLabel: (label: string) => label === "TransientTransactionError",
      }),
    ).toBe(true);
    expect(
      isTransientTransactionError({
        errorLabels: ["UnknownTransactionCommitResult"],
      }),
    ).toBe(true);
    expect(isTransientTransactionError({ code: 112 })).toBe(true);
    expect(isTransientTransactionError({ code: 11000 })).toBe(false);
    expect(isTransientTransactionError(new Error("generic"))).toBe(false);
  });

  it("retries transient errors with snapshot/majority options and succeeds on a later attempt", async () => {
    const fake = createFakeSession();
    const sleep = vi.fn(() => Promise.resolve());
    let attempts = 0;

    const result = await withTransactionRetry(
      () => {
        attempts += 1;
        if (attempts < 3) {
          return Promise.reject(
            Object.assign(new Error("WriteConflict"), {
              errorLabels: ["TransientTransactionError"],
            }),
          );
        }
        return Promise.resolve("committed-ok");
      },
      {
        maxAttempts: 5,
        baseDelayMs: 25,
        startSession: () => Promise.resolve(fake.session),
        sleep,
      },
    );

    expect(result).toBe("committed-ok");
    expect(attempts).toBe(3);
    expect(fake.startTransaction).toHaveBeenCalledTimes(3);
    expect(fake.startTransaction).toHaveBeenCalledWith({
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
      readPreference: "primary",
    });
    expect(fake.abortTransaction).toHaveBeenCalledTimes(2);
    expect(fake.commitTransaction).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(fake.endSession).toHaveBeenCalledTimes(1);
  });

  it("stops after 5 attempts when transient errors persist", async () => {
    const fake = createFakeSession();
    const sleep = vi.fn(() => Promise.resolve());
    let attempts = 0;

    await expect(
      withTransactionRetry(
        () => {
          attempts += 1;
          return Promise.reject(
            Object.assign(new Error("Persistent conflict"), {
              errorLabels: ["TransientTransactionError"],
            }),
          );
        },
        {
          maxAttempts: 5,
          baseDelayMs: 10,
          startSession: () => Promise.resolve(fake.session),
          sleep,
        },
      ),
    ).rejects.toThrow("Persistent conflict");

    expect(attempts).toBe(5);
    expect(sleep).toHaveBeenCalledTimes(4);
    expect(fake.endSession).toHaveBeenCalledTimes(1);
  });

  it("aborts immediately without retrying non-transient domain errors", async () => {
    const fake = createFakeSession();
    const sleep = vi.fn(() => Promise.resolve());
    let attempts = 0;

    await expect(
      withTransactionRetry(
        () => {
          attempts += 1;
          return Promise.reject(AppError.conflict({ en: "Duplicate order", ar: "طلب مكرر" }));
        },
        {
          maxAttempts: 5,
          startSession: () => Promise.resolve(fake.session),
          sleep,
        },
      ),
    ).rejects.toThrow("Duplicate order");

    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(fake.abortTransaction).toHaveBeenCalledTimes(1);
    expect(fake.endSession).toHaveBeenCalledTimes(1);
  });
});
