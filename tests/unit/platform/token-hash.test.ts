import { describe, expect, it } from "vitest";
import { sha256Hex, timingSafeEqualHex } from "../../../src/platform/auth/token-hash.util.js";

describe("token-hash.util", () => {
  it("produces deterministic 64-char SHA-256 hex digests", () => {
    const h1 = sha256Hex("pos_secret_token_123");
    const h2 = sha256Hex("pos_secret_token_123");
    const h3 = sha256Hex("pos_secret_token_456");

    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it("compares equal and unequal hashes safely", () => {
    const hash = sha256Hex("abc");
    expect(timingSafeEqualHex(hash, sha256Hex("abc"))).toBe(true);
    expect(timingSafeEqualHex(hash, sha256Hex("abd"))).toBe(false);
    expect(timingSafeEqualHex(hash, "short")).toBe(false);
  });
});
