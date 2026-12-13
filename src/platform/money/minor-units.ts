import { z } from "zod";
import { AppError } from "../errors/app-error.js";

export const SUPPORTED_CURRENCIES = ["SAR", "KWD", "AED"] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export interface CurrencySpec {
  readonly code: SupportedCurrency;
  readonly decimals: number;
  readonly factor: number;
}

export const CURRENCY_SPECS: Readonly<Record<SupportedCurrency, CurrencySpec>> = {
  SAR: { code: "SAR", decimals: 2, factor: 100 },
  KWD: { code: "KWD", decimals: 3, factor: 1000 },
  AED: { code: "AED", decimals: 2, factor: 100 },
};

const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;

export function isSupportedCurrency(value: string): value is SupportedCurrency {
  return value === "SAR" || value === "KWD" || value === "AED";
}

export function getCurrencySpec(currency: SupportedCurrency): CurrencySpec {
  return CURRENCY_SPECS[currency];
}

export interface ToMinorUnitsOptions {
  allowNegative?: boolean;
}

/**
 * Converts a decimal currency value (number or string) from the POS HTTP boundary
 * into exact integer minor units without floating-point arithmetic.
 */
export function toMinorUnits(
  value: number | string,
  currency: SupportedCurrency,
  options: ToMinorUnitsOptions = {},
): number {
  const { allowNegative = false } = options;
  const spec = getCurrencySpec(currency);

  let raw: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw AppError.badRequest({
        en: `Invalid ${currency} monetary amount`,
        ar: `قيمة المبلغ بعملة ${currency} غير صالحة`,
      });
    }
    raw = Object.is(value, -0) ? "0" : value.toString();
    // Handle scientific notation (e.g., 1e-7) cleanly as invalid precision
    if (raw.includes("e") || raw.includes("E")) {
      throw AppError.badRequest({
        en: `Amount exceeds allowed ${spec.decimals} decimal places for ${currency}`,
        ar: `المبلغ يتجاوز عدد الخانات العشرية المسموح بها (${spec.decimals}) لعملة ${currency}`,
      });
    }
  } else {
    raw = value.trim();
  }

  const match = DECIMAL_PATTERN.exec(raw);
  if (!match) {
    throw AppError.badRequest({
      en: `Invalid ${currency} monetary amount`,
      ar: `قيمة المبلغ بعملة ${currency} غير صالحة`,
    });
  }

  const isNegative = match[1] === "-";
  const wholePart = match[2] ?? "0";
  const fracPart = match[3] ?? "";

  if (fracPart.length > spec.decimals) {
    throw AppError.badRequest({
      en: `Amount exceeds allowed ${spec.decimals} decimal places for ${currency}`,
      ar: `المبلغ يتجاوز عدد الخانات العشرية المسموح بها (${spec.decimals}) لعملة ${currency}`,
    });
  }

  const paddedFrac = fracPart.padEnd(spec.decimals, "0");
  const combinedBigInt = BigInt(`${wholePart}${paddedFrac}`);
  const signedBigInt = isNegative ? -combinedBigInt : combinedBigInt;

  if (!allowNegative && signedBigInt < 0n) {
    throw AppError.badRequest({
      en: `Monetary amount cannot be negative for ${currency}`,
      ar: `لا يمكن أن يكون المبلغ سالباً بعملة ${currency}`,
    });
  }

  const asNumber = Number(signedBigInt);
  if (!Number.isSafeInteger(asNumber)) {
    throw AppError.badRequest({
      en: `Monetary amount exceeds safe integer range for ${currency}`,
      ar: `المبلغ يتجاوز النطاق الآمن للأرقام الصحيحة لعملة ${currency}`,
    });
  }

  return asNumber === 0 ? 0 : asNumber;
}

/**
 * Formats integer minor units into an exact fixed-precision decimal string (e.g., 1050 SAR -> "10.50").
 */
export function formatMinorUnits(minorUnits: number, currency: SupportedCurrency): string {
  if (!Number.isSafeInteger(minorUnits)) {
    throw new Error(`Minor units must be a safe integer, received: ${String(minorUnits)}`);
  }

  const spec = getCurrencySpec(currency);
  const isNegative = minorUnits < 0;
  const absMinor = Math.abs(minorUnits);
  const whole = Math.floor(absMinor / spec.factor);
  const frac = (absMinor % spec.factor).toString().padStart(spec.decimals, "0");

  return `${isNegative ? "-" : ""}${whole}.${frac}`;
}

/**
 * Converts integer minor units to a JSON-safe decimal number at the POS HTTP boundary.
 */
export function fromMinorUnits(minorUnits: number, currency: SupportedCurrency): number {
  return Number(formatMinorUnits(minorUnits, currency));
}

/**
 * Calculates cashback in exact integer minor units using BigInt floor division (P003 Rule 2).
 * cashbackRateBps is in basis points (e.g. 500 bps = 5.00%, 10000 bps = 100.00%).
 */
export function calculateCashbackMinor(netPaidMinor: number, cashbackRateBps: number): number {
  if (!Number.isSafeInteger(netPaidMinor) || netPaidMinor < 0) {
    throw new Error("netPaidMinor must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(cashbackRateBps) || cashbackRateBps < 0 || cashbackRateBps > 10_000) {
    throw new Error("cashbackRateBps must be an integer between 0 and 10000");
  }
  if (netPaidMinor === 0 || cashbackRateBps === 0) {
    return 0;
  }

  const earned = (BigInt(netPaidMinor) * BigInt(cashbackRateBps)) / 10_000n;
  const asNumber = Number(earned);
  if (!Number.isSafeInteger(asNumber)) {
    throw new Error("Calculated cashback exceeds safe integer range");
  }
  return asNumber;
}

/**
 * Reusable Zod 4 schema for validating a non-negative decimal currency amount at the POS HTTP boundary
 * and transforming it immediately into exact integer minor units.
 */
export function createCurrencyAmountSchema(
  currency: SupportedCurrency,
  options: ToMinorUnitsOptions = {},
): z.ZodType<number> {
  const spec = getCurrencySpec(currency);
  return z.union([z.number(), z.string()]).transform((val, ctx) => {
    try {
      return toMinorUnits(val, currency, options);
    } catch {
      ctx.addIssue({
        code: "custom",
        message: `Must be a valid ${currency} amount with at most ${spec.decimals} decimal places`,
      });
      return z.NEVER;
    }
  });
}
