import { AppError } from "../../platform/errors/app-error.js";
import type { BilingualMessage } from "../../platform/http/envelope.js";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import {
  voucherRepository as defaultVoucherRepository,
  type VoucherRepository,
} from "./voucher.repository.js";

/**
 * Intentionally vague anti-enumeration 404 message (P004 Rule 3, A007).
 * Returned identically for non-existent, expired, already-redeemed, wrong-merchant,
 * or concurrently-lost voucher requests.
 */
export const VAGUE_VOUCHER_NOT_FOUND_MESSAGE: BilingualMessage = {
  en: "Reward voucher not found or unavailable",
  ar: "قسيمة المكافأة غير موجودة أو غير متاحة",
};

export interface VoucherCheckResult {
  code: string;
  valueMinor: number;
  currency: SupportedCurrency;
  expiresAt: Date;
}

export interface VoucherRedeemResult {
  code: string;
  status: "redeemed";
  valueMinor: number;
  currency: SupportedCurrency;
  redeemedAt: Date;
  redeemedOrderRef: string | null;
}

export interface VoucherService {
  checkVoucher(merchantId: string, code: string, now?: Date): Promise<VoucherCheckResult>;
  redeemVoucher(
    merchantId: string,
    code: string,
    externalOrderRef?: string | null,
    now?: Date,
  ): Promise<VoucherRedeemResult>;
}

export function createVoucherService(
  repo: VoucherRepository = defaultVoucherRepository,
): VoucherService {
  return {
    async checkVoucher(
      merchantId: string,
      code: string,
      now: Date = new Date(),
    ): Promise<VoucherCheckResult> {
      const voucher = await repo.findActiveByCode(merchantId, code, now);
      if (!voucher) {
        throw AppError.notFound(VAGUE_VOUCHER_NOT_FOUND_MESSAGE);
      }

      return {
        code: voucher.code,
        valueMinor: voucher.valueMinor,
        currency: voucher.currency,
        expiresAt: voucher.expiresAt,
      };
    },

    async redeemVoucher(
      merchantId: string,
      code: string,
      externalOrderRef: string | null = null,
      now: Date = new Date(),
    ): Promise<VoucherRedeemResult> {
      const redeemed = await repo.redeemAtomically(merchantId, code, now, externalOrderRef);
      if (!redeemed || !redeemed.redeemedAt) {
        throw AppError.notFound(VAGUE_VOUCHER_NOT_FOUND_MESSAGE);
      }

      return {
        code: redeemed.code,
        status: "redeemed",
        valueMinor: redeemed.valueMinor,
        currency: redeemed.currency,
        redeemedAt: redeemed.redeemedAt,
        redeemedOrderRef: redeemed.redeemedOrderRef,
      };
    },
  };
}

export const voucherService: VoucherService = createVoucherService();
