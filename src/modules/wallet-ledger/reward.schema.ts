import { z } from "zod";
import { e164PhoneSchema } from "../../platform/phone/phone.util.js";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const voucherCodeSchema = z
  .string()
  .trim()
  .min(1, "Voucher code is required")
  .max(64, "Voucher code must be at most 64 characters");

export const rewardCheckBodySchema = z.object({
  code: voucherCodeSchema,
});

export type RewardCheckBodyDto = z.infer<typeof rewardCheckBodySchema>;

export const rewardRedeemBodySchema = z.object({
  code: voucherCodeSchema,
  externalOrderRef: z
    .string()
    .trim()
    .min(1, "externalOrderRef cannot be empty")
    .max(128, "externalOrderRef must be at most 128 characters")
    .optional(),
});

export type RewardRedeemBodyDto = z.infer<typeof rewardRedeemBodySchema>;

export const walletCheckBodySchema = z.object({
  customerPhone: e164PhoneSchema,
});

export type WalletCheckBodyDto = z.infer<typeof walletCheckBodySchema>;

export const placeHoldHeadersSchema = z.object({
  "idempotency-key": z
    .string()
    .trim()
    .min(1, "Idempotency-Key header is required")
    .max(128, "Idempotency-Key header must be at most 128 characters"),
});

export type PlaceHoldHeadersDto = z.infer<typeof placeHoldHeadersSchema>;

const rawMonetaryInputSchema = z.union([z.number(), z.string()]);

export const placeHoldBodySchema = z.object({
  customerPhone: e164PhoneSchema,
  orderTotal: rawMonetaryInputSchema,
  amount: rawMonetaryInputSchema,
});

export type PlaceHoldBodyDto = z.infer<typeof placeHoldBodySchema>;

export const holdIdParamsSchema = z.object({
  holdId: z
    .string()
    .trim()
    .regex(OBJECT_ID_PATTERN, "holdId must be a valid 24-character hex ObjectId"),
});

export type HoldIdParamsDto = z.infer<typeof holdIdParamsSchema>;
