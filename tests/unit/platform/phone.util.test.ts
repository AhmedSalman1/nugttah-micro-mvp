import { describe, expect, it } from "vitest";
import { AppError } from "../../../src/platform/errors/app-error.js";
import { e164PhoneSchema, normalizePhoneE164 } from "../../../src/platform/phone/phone.util.js";

describe("phone.util (E.164 normalization)", () => {
  it("normalizes GCC and international phone numbers to canonical E.164", () => {
    expect(normalizePhoneE164("+966501234567")).toBe("+966501234567");
    expect(normalizePhoneE164("00966 50-123-4567")).toBe("+966501234567");
    expect(normalizePhoneE164("965 5512 3456")).toBe("+96555123456");
    expect(normalizePhoneE164("+971 (50) 987.6543")).toBe("+971509876543");
  });

  it("rejects malformed, too-short, or local-only phone numbers", () => {
    expect(() => normalizePhoneE164("0501234567")).toThrow(AppError);
    expect(() => normalizePhoneE164("+0123456789")).toThrow(AppError);
    expect(() => normalizePhoneE164("+12345")).toThrow(AppError);
    expect(() => normalizePhoneE164("not-a-phone")).toThrow(AppError);
  });

  it("validates and normalizes via e164PhoneSchema", () => {
    expect(e164PhoneSchema.parse("00966-50-111-2222")).toBe("+966501112222");
    expect(e164PhoneSchema.safeParse("0501112222").success).toBe(false);
  });
});
