import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  createLogger,
  runWithCorrelationContext,
  updateCorrelationContext,
} from "../../../src/platform/logging/logger.js";

function createMemoryDestination(): { stream: Writable; lines: () => Record<string, unknown>[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      callback();
    },
  });

  return {
    stream,
    lines: () =>
      chunks
        .join("")
        .trim()
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe("Pino structured logger", () => {
  it("redacts x-pos-token, authorization, and credential fields from serialized output", () => {
    const { stream, lines } = createMemoryDestination();
    const testLogger = createLogger({ level: "info", destination: stream });

    testLogger.info(
      {
        req: {
          headers: {
            "x-pos-token": "super-secret-pos-token",
            authorization: "Bearer super-secret-partner-token",
            "x-request-id": "req-001",
          },
        },
        payload: {
          password: "secret-password",
          posToken: "raw-pos-token",
          partnerApiKey: "raw-partner-key",
        },
      },
      "Incoming request",
    );

    const parsed = lines();
    expect(parsed).toHaveLength(1);
    const serialized = JSON.stringify(parsed[0]);
    expect(serialized).not.toContain("super-secret-pos-token");
    expect(serialized).not.toContain("super-secret-partner-token");
    expect(serialized).not.toContain("secret-password");
    expect(serialized).not.toContain("raw-pos-token");
    expect(serialized).not.toContain("raw-partner-key");
    expect(serialized).toContain("[REDACTED]");
  });

  it("injects AsyncLocalStorage correlation fields automatically", () => {
    const { stream, lines } = createMemoryDestination();
    const testLogger = createLogger({ level: "info", destination: stream });

    runWithCorrelationContext({ requestId: "req-123", idempotencyKey: "idem-456" }, () => {
      updateCorrelationContext({ merchantId: "merchant-1", branchId: "branch-9" });
      testLogger.info("Processing order");
    });

    const parsed = lines();
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      requestId: "req-123",
      idempotencyKey: "idem-456",
      merchantId: "merchant-1",
      branchId: "branch-9",
      msg: "Processing order",
    });
  });
});
