import type { Request, Response } from "express";
import type { AuthenticatedMerchant } from "../../platform/auth/auth.types.js";
import { AppError } from "../../platform/errors/app-error.js";
import { sendEnvelope } from "../../platform/http/envelope.js";
import { updateCorrelationContext } from "../../platform/logging/logger.js";
import {
  fromMinorUnits,
  toMinorUnits,
  type SupportedCurrency,
} from "../../platform/money/minor-units.js";
import type {
  HoldIdParamsDto,
  PlaceHoldBodyDto,
  PlaceHoldHeadersDto,
  RewardCheckBodyDto,
  RewardRedeemBodyDto,
  WalletCheckBodyDto,
} from "./reward.schema.js";
import { voucherService as defaultVoucherService, type VoucherService } from "./voucher.service.js";
import { walletService as defaultWalletService, type WalletService } from "./wallet.service.js";

export interface WalletBalanceDto {
  customerPhone: string;
  currency: SupportedCurrency;
  currentBalance: number;
  heldBalance: number;
  availableBalance: number;
}

export interface WalletHoldDto {
  holdId: string;
  status: "held" | "completed" | "released";
  customerPhone: string;
  currency: SupportedCurrency;
  orderTotal: number;
  amount: number;
  remainingDue: number;
  expiresAt: string;
  availableBalance: number;
}

function requireMerchant(req: Request): AuthenticatedMerchant {
  if (!req.merchant) {
    throw AppError.unauthorized({
      en: "Invalid or missing POS authentication token",
      ar: "رمز مصادقة نقطة البيع مفقود أو غير صالح",
    });
  }
  return req.merchant;
}

export interface RewardControllerDeps {
  voucherSvc?: VoucherService;
  walletSvc?: WalletService;
}

export function createRewardController(deps: RewardControllerDeps = {}) {
  const voucherSvc = deps.voucherSvc ?? defaultVoucherService;
  const walletSvc = deps.walletSvc ?? defaultWalletService;

  return {
    checkReward: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const body = req.body as RewardCheckBodyDto;

      const result = await voucherSvc.checkVoucher(merchant.merchantId, body.code);

      sendEnvelope(
        res,
        200,
        {
          en: "Reward voucher is valid and available",
          ar: "قسيمة المكافأة صالحة ومتاحة للاستخدام",
        },
        {
          code: result.code,
          value: fromMinorUnits(result.valueMinor, result.currency),
          currency: result.currency,
          expiresAt: result.expiresAt.toISOString(),
        },
      );
    },

    redeemReward: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const body = req.body as RewardRedeemBodyDto;

      const result = await voucherSvc.redeemVoucher(
        merchant.merchantId,
        body.code,
        body.externalOrderRef ?? null,
      );

      sendEnvelope(
        res,
        200,
        {
          en: "Reward voucher redeemed successfully",
          ar: "تم استبدال قسيمة المكافأة بنجاح",
        },
        {
          code: result.code,
          status: result.status,
          value: fromMinorUnits(result.valueMinor, result.currency),
          currency: result.currency,
          redeemedAt: result.redeemedAt.toISOString(),
          redeemedOrderRef: result.redeemedOrderRef,
        },
      );
    },

    checkWalletBalance: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const body = req.body as WalletCheckBodyDto;

      const balance = await walletSvc.getWalletBalance(
        merchant.merchantId,
        merchant.currency,
        body.customerPhone,
      );

      const data: WalletBalanceDto = {
        customerPhone: balance.customerPhone,
        currency: balance.currency,
        currentBalance: fromMinorUnits(balance.currentBalanceMinor, balance.currency),
        heldBalance: fromMinorUnits(balance.heldBalanceMinor, balance.currency),
        availableBalance: fromMinorUnits(balance.availableBalanceMinor, balance.currency),
      };

      sendEnvelope(
        res,
        200,
        {
          en: "Wallet balance retrieved successfully",
          ar: "تم استرجاع رصيد المحفظة بنجاح",
        },
        data,
      );
    },

    placeHold: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const body = req.body as PlaceHoldBodyDto;
      const validated = res.locals["validated"] as { headers?: PlaceHoldHeadersDto } | undefined;
      const idempotencyKey =
        validated?.headers?.["idempotency-key"] ??
        (typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"].trim()
          : "");

      if (!idempotencyKey) {
        throw AppError.badRequest({
          en: "Idempotency-Key header is required",
          ar: "ترويسة Idempotency-Key مطلوبة",
        });
      }

      updateCorrelationContext({ idempotencyKey });

      const orderTotalMinor = toMinorUnits(body.orderTotal, merchant.currency);
      const amountMinor = toMinorUnits(body.amount, merchant.currency);

      const result = await walletSvc.placeHold({
        merchantId: merchant.merchantId,
        currency: merchant.currency,
        customerPhone: body.customerPhone,
        idempotencyKey,
        orderTotalMinor,
        amountMinor,
      });

      const data: WalletHoldDto = {
        holdId: result.holdId,
        status: result.status,
        customerPhone: result.customerPhone,
        currency: result.currency,
        orderTotal: fromMinorUnits(result.orderTotalMinor, result.currency),
        amount: fromMinorUnits(result.amountMinor, result.currency),
        remainingDue: fromMinorUnits(result.remainingDueMinor, result.currency),
        expiresAt: result.expiresAt.toISOString(),
        availableBalance: fromMinorUnits(result.availableBalanceMinor, result.currency),
      };

      sendEnvelope(
        res,
        200,
        {
          en: "Wallet hold placed successfully",
          ar: "تم حجز رصيد المحفظة بنجاح",
        },
        data,
      );
    },

    confirmHold: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const params = req.params as unknown as HoldIdParamsDto;

      const result = await walletSvc.confirmHold(merchant.merchantId, params.holdId);

      sendEnvelope(
        res,
        200,
        {
          en: "Wallet hold confirmed successfully",
          ar: "تم تأكيد حجز المحفظة بنجاح",
        },
        {
          holdId: result.holdId,
          status: result.status,
          customerPhone: result.customerPhone,
          currency: result.currency,
          amount: fromMinorUnits(result.amountMinor, result.currency),
          completedAt: result.completedAt?.toISOString() ?? null,
          currentBalance: fromMinorUnits(result.currentBalanceMinor, result.currency),
          heldBalance: fromMinorUnits(result.heldBalanceMinor, result.currency),
          availableBalance: fromMinorUnits(result.availableBalanceMinor, result.currency),
        },
      );
    },

    releaseHold: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const params = req.params as unknown as HoldIdParamsDto;

      const result = await walletSvc.releaseHold(merchant.merchantId, params.holdId, "cancelled");

      sendEnvelope(
        res,
        200,
        {
          en: "Wallet hold released successfully",
          ar: "تم إلغاء حجز المحفظة وإعادة الرصيد المتاح بنجاح",
        },
        {
          holdId: result.holdId,
          status: result.status,
          releaseReason: result.releaseReason,
          customerPhone: result.customerPhone,
          currency: result.currency,
          amount: fromMinorUnits(result.amountMinor, result.currency),
          releasedAt: result.releasedAt?.toISOString() ?? null,
          currentBalance: fromMinorUnits(result.currentBalanceMinor, result.currency),
          heldBalance: fromMinorUnits(result.heldBalanceMinor, result.currency),
          availableBalance: fromMinorUnits(result.availableBalanceMinor, result.currency),
        },
      );
    },
  };
}
