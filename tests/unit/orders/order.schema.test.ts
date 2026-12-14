import { describe, expect, it } from "vitest";
import {
  MAX_ORDER_ITEMS,
  orderCreateBodySchema,
  parseOrderMonetaryAmounts,
} from "../../../src/modules/orders/order.schema.js";
import { AppError } from "../../../src/platform/errors/app-error.js";

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    externalOrderId: "POS-ORD-2026-0001",
    externalBranchId: "BR-RIYADH-01",
    customerPhone: "+966 50-123-4567",
    items: [
      {
        externalItemId: "ITEM-LATTE-01",
        name: { en: "Iced Latte", ar: "لاتيه مثلج" },
        unitPrice: 25.0,
        quantity: 4,
      },
    ],
    grossTotal: 100.0,
    discount: 0,
    walletRedeemed: 30.0,
    netPaid: 70.0,
    completedAt: "2026-12-14T18:30:00.000Z",
    ...overrides,
  };
}

describe("order.schema", () => {
  describe("orderCreateBodySchema", () => {
    it("parses valid payload, normalizes E.164 phone, and converts completedAt to Date", () => {
      const parsed = orderCreateBodySchema.parse(validPayload());

      expect(parsed.externalOrderId).toBe("POS-ORD-2026-0001");
      expect(parsed.externalBranchId).toBe("BR-RIYADH-01");
      expect(parsed.customerPhone).toBe("+966501234567");
      expect(parsed.completedAt).toBeInstanceOf(Date);
      expect(parsed.completedAt?.toISOString()).toBe("2026-12-14T18:30:00.000Z");
    });

    it("accepts anonymous orders with omitted or null customerPhone and defaults discount/walletRedeemed to 0", () => {
      const omitted = orderCreateBodySchema.parse(
        validPayload({
          customerPhone: undefined,
          discount: undefined,
          walletRedeemed: undefined,
          netPaid: undefined,
          completedAt: undefined,
        }),
      );
      expect(omitted.customerPhone).toBeUndefined();
      expect(omitted.discount).toBe(0);
      expect(omitted.walletRedeemed).toBe(0);
      expect(omitted.completedAt).toBeUndefined();

      const explicitNull = orderCreateBodySchema.parse(validPayload({ customerPhone: null }));
      expect(explicitNull.customerPhone).toBeNull();
    });

    it("rejects invalid customerPhone format", () => {
      const res = orderCreateBodySchema.safeParse(validPayload({ customerPhone: "0501234567" }));
      expect(res.success).toBe(false);
    });

    it("rejects empty items array and oversized items array (> 200)", () => {
      expect(orderCreateBodySchema.safeParse(validPayload({ items: [] })).success).toBe(false);

      const oversized = Array.from({ length: MAX_ORDER_ITEMS + 1 }, (_, idx) => ({
        externalItemId: `ITEM-${idx}`,
        name: { en: `Item ${idx}`, ar: `صنف ${idx}` },
        unitPrice: 1,
        quantity: 1,
      }));
      expect(orderCreateBodySchema.safeParse(validPayload({ items: oversized })).success).toBe(
        false,
      );
    });

    it("rejects non-integer or zero quantity", () => {
      const zeroQty = validPayload({
        items: [
          {
            externalItemId: "ITEM-1",
            name: { en: "Latte", ar: "لاتيه" },
            unitPrice: 10,
            quantity: 0,
          },
        ],
      });
      expect(orderCreateBodySchema.safeParse(zeroQty).success).toBe(false);

      const fractionalQty = validPayload({
        items: [
          {
            externalItemId: "ITEM-1",
            name: { en: "Latte", ar: "لاتيه" },
            unitPrice: 10,
            quantity: 1.5,
          },
        ],
      });
      expect(orderCreateBodySchema.safeParse(fractionalQty).success).toBe(false);
    });

    it("rejects invalid completedAt timestamp without timezone offset", () => {
      const res = orderCreateBodySchema.safeParse(
        validPayload({ completedAt: "2026-12-14 18:30:00" }),
      );
      expect(res.success).toBe(false);
    });
  });

  describe("parseOrderMonetaryAmounts", () => {
    it("converts SAR (2 decimals) and computes lineTotalMinor without requiring sum === grossTotal (VAT)", () => {
      const dto = orderCreateBodySchema.parse(
        validPayload({
          items: [
            {
              externalItemId: "ITEM-1",
              name: { en: "Coffee", ar: "قهوة" },
              unitPrice: 10.5,
              quantity: 2,
            },
          ],
          // 21.00 subtotal + 15% VAT = 24.15 SAR
          grossTotal: 24.15,
          discount: 1.15,
          walletRedeemed: 3.0,
          netPaid: 20.0,
        }),
      );

      const parsed = parseOrderMonetaryAmounts(dto, "SAR");
      expect(parsed.grossTotalMinor).toBe(2415);
      expect(parsed.discountMinor).toBe(115);
      expect(parsed.walletRedeemedMinor).toBe(300);
      expect(parsed.netPaidMinor).toBe(2000);
      expect(parsed.items[0]?.unitPriceMinor).toBe(1050);
      expect(parsed.items[0]?.lineTotalMinor).toBe(2100);
    });

    it("converts KWD (3 decimals) accurately without float drift", () => {
      const dto = orderCreateBodySchema.parse(
        validPayload({
          items: [
            {
              externalItemId: "ITEM-KWD",
              name: { en: "Machboos", ar: "مجبوس" },
              unitPrice: "3.500",
              quantity: 3,
            },
          ],
          grossTotal: "10.500",
          discount: 0,
          walletRedeemed: 0,
          netPaid: "10.500",
        }),
      );

      const parsed = parseOrderMonetaryAmounts(dto, "KWD");
      expect(parsed.grossTotalMinor).toBe(10500);
      expect(parsed.netPaidMinor).toBe(10500);
      expect(parsed.items[0]?.unitPriceMinor).toBe(3500);
      expect(parsed.items[0]?.lineTotalMinor).toBe(10500);
    });

    it("rejects excessive decimal precision for SAR/AED (3 decimals) and KWD (4 decimals)", () => {
      const sarDto = orderCreateBodySchema.parse(
        validPayload({ grossTotal: 10.123, walletRedeemed: 0, netPaid: undefined }),
      );
      expect(() => parseOrderMonetaryAmounts(sarDto, "SAR")).toThrow(AppError);
      expect(() => parseOrderMonetaryAmounts(sarDto, "AED")).toThrow(AppError);

      const kwdDto = orderCreateBodySchema.parse(
        validPayload({ grossTotal: "10.1234", walletRedeemed: 0, netPaid: undefined }),
      );
      expect(() => parseOrderMonetaryAmounts(kwdDto, "KWD")).toThrow(AppError);
    });

    it("rejects negative amounts", () => {
      const negDto = orderCreateBodySchema.parse(
        validPayload({ discount: -5, walletRedeemed: 0, netPaid: undefined }),
      );
      expect(() => parseOrderMonetaryAmounts(negDto, "SAR")).toThrow(AppError);
    });

    it("rejects when discount + walletRedeemed exceeds grossTotal", () => {
      const dto = orderCreateBodySchema.parse(
        validPayload({ grossTotal: 50, discount: 20, walletRedeemed: 35, netPaid: undefined }),
      );
      expect(() => parseOrderMonetaryAmounts(dto, "SAR")).toThrow(AppError);
    });

    it("rejects when optional netPaid does not match grossTotal - discount - walletRedeemed", () => {
      const dto = orderCreateBodySchema.parse(
        validPayload({ grossTotal: 100, discount: 10, walletRedeemed: 30, netPaid: 65 }),
      );
      expect(() => parseOrderMonetaryAmounts(dto, "SAR")).toThrow(AppError);
    });
  });
});
