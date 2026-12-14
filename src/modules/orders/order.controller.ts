import type { Request, Response } from "express";
import type { AuthenticatedMerchant } from "../../platform/auth/auth.types.js";
import { AppError } from "../../platform/errors/app-error.js";
import { sendEnvelope } from "../../platform/http/envelope.js";
import { fromMinorUnits } from "../../platform/money/minor-units.js";
import { parseOrderMonetaryAmounts, type OrderCreateBodyDto } from "./order.schema.js";
import { orderService as defaultOrderService, type OrderService } from "./order.service.js";

function requireMerchant(req: Request): AuthenticatedMerchant {
  if (!req.merchant) {
    throw AppError.unauthorized({
      en: "Invalid or missing POS authentication token",
      ar: "رمز مصادقة نقطة البيع مفقود أو غير صالح",
    });
  }
  return req.merchant;
}

export interface OrderControllerDeps {
  orderSvc?: OrderService;
}

export function createOrderController(deps: OrderControllerDeps = {}) {
  const orderSvc = deps.orderSvc ?? defaultOrderService;

  return {
    createOrder: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const body = req.body as OrderCreateBodyDto;

      const amounts = parseOrderMonetaryAmounts(body, merchant.currency);

      const result = await orderSvc.createOrder({
        merchantId: merchant.merchantId,
        currency: merchant.currency,
        cashbackRateBps: merchant.cashbackRateBps,
        externalOrderId: body.externalOrderId,
        externalBranchId: body.externalBranchId,
        customerPhone: body.customerPhone ?? null,
        items: amounts.items,
        grossTotalMinor: amounts.grossTotalMinor,
        discountMinor: amounts.discountMinor,
        walletRedeemedMinor: amounts.walletRedeemedMinor,
        netPaidMinor: amounts.netPaidMinor,
        completedAt: body.completedAt,
      });

      sendEnvelope(
        res,
        200,
        {
          en: "Order recorded successfully",
          ar: "تم تسجيل الطلب بنجاح",
        },
        {
          orderId: result.orderId,
          externalOrderId: result.externalOrderId,
          externalBranchId: result.externalBranchId,
          customerPhone: result.customerPhone,
          currency: result.currency,
          grossTotal: fromMinorUnits(result.grossTotalMinor, result.currency),
          discount: fromMinorUnits(result.discountMinor, result.currency),
          walletRedeemed: fromMinorUnits(result.walletRedeemedMinor, result.currency),
          netPaid: fromMinorUnits(result.netPaidMinor, result.currency),
          cashbackEarned: fromMinorUnits(result.cashbackEarnedMinor, result.currency),
          walletBalance: result.walletBalance
            ? {
                currentBalance: fromMinorUnits(
                  result.walletBalance.currentBalanceMinor,
                  result.currency,
                ),
                heldBalance: fromMinorUnits(result.walletBalance.heldBalanceMinor, result.currency),
                availableBalance: fromMinorUnits(
                  result.walletBalance.availableBalanceMinor,
                  result.currency,
                ),
              }
            : null,
          status: result.status,
          completedAt: result.completedAt.toISOString(),
        },
      );
    },
  };
}
