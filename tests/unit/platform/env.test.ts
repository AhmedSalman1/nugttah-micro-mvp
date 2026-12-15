import { describe, expect, it } from "vitest";
import { parseEnv } from "../../../src/platform/config/env.js";

describe("parseEnv", () => {
  it("applies safe defaults in development", () => {
    const env = parseEnv({});

    expect(env).toEqual({
      NODE_ENV: "development",
      PORT: 3000,
      MONGODB_URI: "mongodb://localhost:27017/nugttah_dev?replicaSet=rs0&directConnection=true",
      LOG_LEVEL: "info",
      OPS_OPERATOR_API_KEY: undefined,
      OUTBOX_POLL_INTERVAL_MS: 1000,
      OUTBOX_LOCK_TIMEOUT_MS: 60_000,
      OUTBOX_STALE_LOCK_CHECK_MS: 30_000,
      HOLD_SWEEPER_INTERVAL_MS: 30_000,
      HOLD_SWEEPER_BATCH_SIZE: 100,
      WISER_ROLLUP_INTERVAL_MS: 3_600_000,
    });
  });

  it("parses valid explicit production environment variables", () => {
    const env = parseEnv({
      NODE_ENV: "production",
      PORT: "8080",
      MONGODB_URI: "mongodb://mongo:27017/nugttah_prod?replicaSet=rs0",
      LOG_LEVEL: "warn",
      OPS_OPERATOR_API_KEY: "prod_ops_secret_key_1234567890",
      HOLD_SWEEPER_INTERVAL_MS: "15000",
      HOLD_SWEEPER_BATCH_SIZE: "250",
      WISER_ROLLUP_INTERVAL_MS: "900000",
    });

    expect(env).toEqual({
      NODE_ENV: "production",
      PORT: 8080,
      MONGODB_URI: "mongodb://mongo:27017/nugttah_prod?replicaSet=rs0",
      LOG_LEVEL: "warn",
      OPS_OPERATOR_API_KEY: "prod_ops_secret_key_1234567890",
      OUTBOX_POLL_INTERVAL_MS: 1000,
      OUTBOX_LOCK_TIMEOUT_MS: 60_000,
      OUTBOX_STALE_LOCK_CHECK_MS: 30_000,
      HOLD_SWEEPER_INTERVAL_MS: 15_000,
      HOLD_SWEEPER_BATCH_SIZE: 250,
      WISER_ROLLUP_INTERVAL_MS: 900_000,
    });
  });

  it("fails fast when MONGODB_URI is missing in production", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        PORT: "3000",
      }),
    ).toThrow(/MONGODB_URI is required in production/);
  });

  it("fails fast on invalid PORT or invalid MONGODB_URI scheme", () => {
    expect(() => parseEnv({ PORT: "not-a-port" })).toThrow(/Invalid environment configuration/);
    expect(() => parseEnv({ PORT: "70000" })).toThrow(/Invalid environment configuration/);
    expect(() => parseEnv({ MONGODB_URI: "http://localhost:27017/db" })).toThrow(
      /MONGODB_URI must start with mongodb:\/\/ or mongodb\+srv:\/\//,
    );
  });
});
