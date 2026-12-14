import { z } from "zod";
import { AppError } from "../../platform/errors/app-error.js";
import { toMinorUnits, type SupportedCurrency } from "../../platform/money/minor-units.js";
import { e164PhoneSchema } from "../../platform/phone/phone.util.js";
import type { OrderItemSnapshot } from "./order.model.js";

export const MAX_ORDER_ITEMS = 200;

const bilingualNameZodSchema = z.object({
  en: z.string().trim().min(1, "English name is required").max(200),
  ar: z.string().trim().min(1, "Arabic name is required").max(200),
});

const rawMonetaryInputSchema = z.union([z.number(), z.string()]);

const orderItemInputSchema = z.object({
  externalItemId: z.string().trim().min(1, "externalItemId is required").max(128),
  name: bilingualNameZodSchema,
  unitPrice: rawMonetaryInputSchema,
  quantity: z
    .number()
    .int("quantity must be an integer")
    .min(1, "quantity must be at least 1")
    .max(10_000, "quantity must be at most 10000"),
});

const isoUtcDateSchema = z.iso
  .datetime({ offset: true, message: "completedAt must be a valid ISO-8601 UTC timestamp" })
  .transform((value) => new Date(value));

export const orderCreateBodySchema = z.object({
  externalOrderId: z.string().trim().min(1, "externalOrderId is required").max(128),
  externalBranchId: z.string().trim().min(1, "externalBranchId is required").max(128),
  customerPhone: z.union([e164PhoneSchema, z.null()]).optional(),
  items: z
    .array(orderItemInputSchema)
    .min(1, "items must contain at least one item")
    .max(MAX_ORDER_ITEMS, `items cannot exceed ${MAX_ORDER_ITEMS} per order`),
  grossTotal: rawMonetaryInputSchema,
  discount: rawMonetaryInputSchema.optional().default(0),
  walletRedeemed: rawMonetaryInputSchema.optional().default(0),
  netPaid: rawMonetaryInputSchema.optional(),
  completedAt: isoUtcDateSchema.optional(),
});

export type OrderCreateBodyDto = z.infer<typeof orderCreateBodySchema>;

export interface ParsedOrderAmounts {
  items: OrderItemSnapshot[];
  grossTotalMinor: number;
  discountMinor: number;
  walletRedeemedMinor: number;
  netPaidMinor: number;
}

/**
 * Converts decimal monetary values from the POS HTTP boundary into exact integer minor units
 * against the authenticated merchant's currency and enforces net-paid consistency.
 */
export function parseOrderMonetaryAmounts(
  body: OrderCreateBodyDto,
  currency: SupportedCurrency,
): ParsedOrderAmounts {
  const grossTotalMinor = toMinorUnits(body.grossTotal, currency, { allowNegative: false });
  const discountMinor = toMinorUnits(body.discount, currency, { allowNegative: false });
  const walletRedeemedMinor = toMinorUnits(body.walletRedeemed, currency, { allowNegative: false });

  if (discountMinor + walletRedeemedMinor > grossTotalMinor) {
    throw AppError.badRequest({
      en: "Sum of discount and walletRedeemed cannot exceed grossTotal",
      ar: "لا يمكن أن يتجاوز مجموع الخصم والرصيد المستبدل من المحفظة إجمالي الطلب",
    });
  }

  const expectedNetPaidMinor = grossTotalMinor - discountMinor - walletRedeemedMinor;

  if (body.netPaid !== undefined) {
    const providedNetPaidMinor = toMinorUnits(body.netPaid, currency, { allowNegative: false });
    if (providedNetPaidMinor !== expectedNetPaidMinor) {
      throw AppError.badRequest({
        en: "netPaid does not match grossTotal - discount - walletRedeemed",
        ar: "صافي المبلغ المدفوع لا يطابق الإجمالي مطروحاً منه الخصم والرصيد المستبدل من المحفظة",
      });
    }
  }

  const items: OrderItemSnapshot[] = body.items.map((item) => {
    const unitPriceMinor = toMinorUnits(item.unitPrice, currency, { allowNegative: false });
    const lineTotalMinor = unitPriceMinor * item.quantity;
    if (!Number.isSafeInteger(lineTotalMinor)) {
      throw AppError.badRequest({
        en: "Order line item total exceeds safe integer range",
        ar: "إجمالي عنصر الطلب يتجاوز النطاق الآمن للأرقام الصحيحة",
      });
    }

    return {
      externalItemId: item.externalItemId,
      name: item.name,
      unitPriceMinor,
      quantity: item.quantity,
      lineTotalMinor,
    };
  });

  return {
    items,
    grossTotalMinor,
    discountMinor,
    walletRedeemedMinor,
    netPaidMinor: expectedNetPaidMinor,
  };
}
