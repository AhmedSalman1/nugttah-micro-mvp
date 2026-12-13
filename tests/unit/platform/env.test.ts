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
    });
  });

  it("parses valid explicit production environment variables", () => {
    const env = parseEnv({
      NODE_ENV: "production",
      PORT: "8080",
      MONGODB_URI: "mongodb://mongo:27017/nugttah_prod?replicaSet=rs0",
      LOG_LEVEL: "warn",
    });

    expect(env).toEqual({
      NODE_ENV: "production",
      PORT: 8080,
      MONGODB_URI: "mongodb://mongo:27017/nugttah_prod?replicaSet=rs0",
      LOG_LEVEL: "warn",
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
