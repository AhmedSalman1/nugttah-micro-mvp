import { z } from "zod";
import { AppError } from "../errors/app-error.js";

const E164_PATTERN = /^\+[1-9]\d{7,14}$/;

/**
 * Normalizes GCC and international phone numbers to canonical E.164 format (e.g., "+966501234567").
 * Strips whitespace, hyphens, parentheses, and dots, and converts leading "00" prefix to "+".
 */
export function normalizePhoneE164(raw: string): string {
  const cleaned = raw.trim().replace(/[\s\-().]/g, "");

  let candidate: string;
  if (cleaned.startsWith("00")) {
    candidate = `+${cleaned.slice(2)}`;
  } else if (cleaned.startsWith("+")) {
    candidate = cleaned;
  } else if (/^[1-9]\d{7,14}$/.test(cleaned)) {
    candidate = `+${cleaned}`;
  } else {
    throw AppError.badRequest({
      en: "Invalid international phone number format; expected E.164 (e.g., +966501234567)",
      ar: "صيغة رقم الجوال الدولي غير صالحة؛ يجب استخدام صيغة E.164 (مثال: +966501234567)",
    });
  }

  if (!E164_PATTERN.test(candidate)) {
    throw AppError.badRequest({
      en: "Invalid international phone number format; expected E.164 (e.g., +966501234567)",
      ar: "صيغة رقم الجوال الدولي غير صالحة؛ يجب استخدام صيغة E.164 (مثال: +966501234567)",
    });
  }

  return candidate;
}

/**
 * Reusable Zod 4 schema validating and normalizing an international phone number into E.164.
 */
export const e164PhoneSchema: z.ZodType<string> = z.string().transform((val, ctx) => {
  try {
    return normalizePhoneE164(val);
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "Invalid international phone number format (expected E.164)",
    });
    return z.NEVER;
  }
});
