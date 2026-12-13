import { describe, expect, it } from "vitest";
import { AppError } from "../../../src/platform/errors/app-error.js";
import {
  calculateCashbackMinor,
  createCurrencyAmountSchema,
  formatMinorUnits,
  fromMinorUnits,
  toMinorUnits,
} from "../../../src/platform/money/minor-units.js";

describe("minor-units (GCC currency precision)", () => {
  it("converts SAR, AED (2 decimals) and KWD (3 decimals) without floating-point drift", () => {
    expect(toMinorUnits("19.99", "SAR")).toBe(1999);
    expect(toMinorUnits(19.99, "SAR")).toBe(1999);
    expect(toMinorUnits("0.1", "SAR") + toMinorUnits("0.2", "SAR")).toBe(30);
    expect(toMinorUnits("100", "SAR")).toBe(10_000);
    expect(toMinorUnits("10.5", "AED")).toBe(1050);

    expect(toMinorUnits("1.005", "KWD")).toBe(1005);
    expect(toMinorUnits(0.001, "KWD")).toBe(1);
    expect(toMinorUnits("25.5", "KWD")).toBe(25_500);
    expect(toMinorUnits(0, "KWD")).toBe(0);
  });

  it("formats and converts minor units back to exact decimals", () => {
    expect(formatMinorUnits(1999, "SAR")).toBe("19.99");
    expect(fromMinorUnits(1999, "SAR")).toBe(19.99);
    expect(formatMinorUnits(1005, "KWD")).toBe("1.005");
    expect(fromMinorUnits(1005, "KWD")).toBe(1.005);
    expect(formatMinorUnits(5, "AED")).toBe("0.05");
    expect(formatMinorUnits(-250, "SAR")).toBe("-2.50");
  });

  it("rejects over-precision, negative (by default), NaN, Infinity, and malformed values", () => {
    expect(() => toMinorUnits("10.123", "SAR")).toThrow(AppError);
    expect(() => toMinorUnits("10.123", "AED")).toThrow(AppError);
    expect(() => toMinorUnits("10.1234", "KWD")).toThrow(AppError);
    expect(() => toMinorUnits("-1.00", "SAR")).toThrow(AppError);
    expect(() => toMinorUnits(Number.NaN, "SAR")).toThrow(AppError);
    expect(() => toMinorUnits(Number.POSITIVE_INFINITY, "SAR")).toThrow(AppError);
    expect(() => toMinorUnits("abc", "SAR")).toThrow(AppError);

    expect(toMinorUnits("-1.50", "SAR", { allowNegative: true })).toBe(-150);
  });

  it("calculates cashback rounded down (floor) to nearest whole minor unit", () => {
    // 70.00 SAR (7000 halalas) at 10% (1000 bps) = 700 halalas (7.00 SAR)
    expect(calculateCashbackMinor(7000, 1000)).toBe(700);
    // 99 halalas at 5% (500 bps) = 4.95 -> floored to 4 halalas (never rounds up)
    expect(calculateCashbackMinor(99, 500)).toBe(4);
    // 10.001 KWD (10001 fils) at 5% (500 bps) = 500.05 -> floored to 500 fils
    expect(calculateCashbackMinor(10_001, 500)).toBe(500);
    expect(calculateCashbackMinor(0, 500)).toBe(0);
    expect(calculateCashbackMinor(5000, 0)).toBe(0);
  });

  it("validates and transforms amounts via createCurrencyAmountSchema", () => {
    const sarSchema = createCurrencyAmountSchema("SAR");
    expect(sarSchema.parse("42.75")).toBe(4275);
    expect(sarSchema.parse(42.75)).toBe(4275);
    expect(sarSchema.safeParse("42.755").success).toBe(false);
    expect(sarSchema.safeParse("-1").success).toBe(false);
  });
});
