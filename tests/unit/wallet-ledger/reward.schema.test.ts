import { describe, expect, it } from "vitest";
import {
  holdIdParamsSchema,
  placeHoldBodySchema,
  placeHoldHeadersSchema,
  rewardCheckBodySchema,
  rewardRedeemBodySchema,
  walletCheckBodySchema,
} from "../../../src/modules/wallet-ledger/reward.schema.js";
import { toMinorUnits } from "../../../src/platform/money/minor-units.js";

describe("wallet-ledger Zod schemas & GCC precision", () => {
  it("validates and trims reward-check code", () => {
    const parsed = rewardCheckBodySchema.parse({ code: "  VIP-2026  " });
    expect(parsed.code).toBe("VIP-2026");

    expect(() => rewardCheckBodySchema.parse({ code: "   " })).toThrow();
    expect(() => rewardCheckBodySchema.parse({ code: "A".repeat(65) })).toThrow();
  });

  it("validates reward-redeem payload with optional externalOrderRef", () => {
    expect(rewardRedeemBodySchema.parse({ code: "VOUCH-1" })).toEqual({ code: "VOUCH-1" });
    expect(
      rewardRedeemBodySchema.parse({ code: "VOUCH-1", externalOrderRef: "  ORD-100  " }),
    ).toEqual({
      code: "VOUCH-1",
      externalOrderRef: "ORD-100",
    });
    expect(() =>
      rewardRedeemBodySchema.parse({ code: "VOUCH-1", externalOrderRef: "   " }),
    ).toThrow();
  });

  it("normalizes GCC customer phone numbers to E.164 on wallet-check and place-hold", () => {
    expect(walletCheckBodySchema.parse({ customerPhone: "00966 50-123-4567" })).toEqual({
      customerPhone: "+966501234567",
    });

    expect(
      placeHoldBodySchema.parse({
        customerPhone: "+965 5512 3456",
        orderTotal: "15.250",
        amount: 5.125,
      }),
    ).toEqual({
      customerPhone: "+96555123456",
      orderTotal: "15.250",
      amount: 5.125,
    });

    expect(() => walletCheckBodySchema.parse({ customerPhone: "invalid-phone" })).toThrow();
  });

  it("requires non-empty Idempotency-Key header on hold placement", () => {
    expect(placeHoldHeadersSchema.parse({ "idempotency-key": "  idem-hold-001  " })).toEqual({
      "idempotency-key": "idem-hold-001",
    });

    expect(() => placeHoldHeadersSchema.parse({})).toThrow();
    expect(() => placeHoldHeadersSchema.parse({ "idempotency-key": "   " })).toThrow();
  });

  it("validates 24-hex ObjectId holdId route parameter", () => {
    const validId = "507f1f77bcf86cd799439011";
    expect(holdIdParamsSchema.parse({ holdId: validId })).toEqual({ holdId: validId });
    expect(() => holdIdParamsSchema.parse({ holdId: "not-an-object-id" })).toThrow();
  });

  it("enforces exact GCC minor-unit precision for SAR, KWD, and AED", () => {
    expect(toMinorUnits("25.50", "SAR")).toBe(2550);
    expect(toMinorUnits("12.345", "KWD")).toBe(12345);
    expect(toMinorUnits(10.05, "AED")).toBe(1005);

    expect(() => toMinorUnits("10.123", "SAR")).toThrow();
    expect(() => toMinorUnits("10.1234", "KWD")).toThrow();
    expect(() => toMinorUnits("-5.00", "AED")).toThrow();
  });
});
