import { describe, expect, it } from "vitest";
import {
  branchMenuParamsSchema,
  createMenuPushItemSchema,
  menuPushBodySchema,
} from "../../../src/modules/pos-sync/menu-sync.schema.js";

describe("pos-sync menu-sync.schema", () => {
  const validBaseItem = {
    externalItemId: "ITEM-BURGER-01",
    category: {
      externalCategoryId: "CAT-MAIN",
      name: { en: "Main Dishes", ar: "الأطباق الرئيسية" },
    },
    name: { en: "Classic Burger", ar: "برجر كلاسيك" },
    price: 35.5,
    modifierGroups: [
      {
        externalGroupId: "MOD-CHEESE",
        name: { en: "Extra Cheese", ar: "جبنة إضافية" },
        minSelections: 0,
        maxSelections: 2,
        options: [
          {
            externalOptionId: "OPT-CHEDDAR",
            name: { en: "Cheddar", ar: "شيدر" },
            price: 4.25,
          },
        ],
      },
    ],
  };

  it("validates top-level menuPushBodySchema and branchMenuParamsSchema", () => {
    const body = menuPushBodySchema.parse({
      externalBranchId: "  BR-RIYADH-01 ",
      items: [validBaseItem],
    });
    expect(body.externalBranchId).toBe("BR-RIYADH-01");
    expect(body.items).toHaveLength(1);

    const params = branchMenuParamsSchema.parse({ externalBranchId: " BR-01 " });
    expect(params.externalBranchId).toBe("BR-01");

    expect(menuPushBodySchema.safeParse({ externalBranchId: "BR-01", items: [] }).success).toBe(
      false,
    );
    expect(menuPushBodySchema.safeParse({ externalBranchId: "   ", items: [{}] }).success).toBe(
      false,
    );
  });

  it("parses SAR and AED items (2 decimals) and KWD items (3 decimals) into exact minor units", () => {
    const sarSchema = createMenuPushItemSchema("SAR");
    const sarParsed = sarSchema.parse(validBaseItem);
    expect(sarParsed.priceMinor).toBe(3550);
    expect(sarParsed.isAvailable).toBe(true);
    expect(sarParsed.isDeleted).toBe(false);
    expect(sarParsed.modifierGroups[0]?.options[0]?.priceMinor).toBe(425);
    expect(sarParsed.modifierGroups[0]?.options[0]?.isAvailable).toBe(true);

    const aedSchema = createMenuPushItemSchema("AED");
    const aedParsed = aedSchema.parse({ ...validBaseItem, price: "12.05", modifierGroups: [] });
    expect(aedParsed.priceMinor).toBe(1205);

    const kwdSchema = createMenuPushItemSchema("KWD");
    const kwdParsed = kwdSchema.parse({
      ...validBaseItem,
      price: 10.123,
      modifierGroups: [
        {
          externalGroupId: "MOD-SAUCE",
          name: { en: "Sauce", ar: "صوص" },
          minSelections: 1,
          maxSelections: 1,
          options: [
            {
              externalOptionId: "OPT-GARLIC",
              name: { en: "Garlic", ar: "ثوم" },
              price: 0.255,
              isAvailable: false,
            },
          ],
        },
      ],
    });
    expect(kwdParsed.priceMinor).toBe(10123);
    expect(kwdParsed.modifierGroups[0]?.options[0]?.priceMinor).toBe(255);
    expect(kwdParsed.modifierGroups[0]?.options[0]?.isAvailable).toBe(false);
  });

  it("rejects negative prices, over-precision amounts, missing externalItemId, and invalid modifier bounds", () => {
    const sarSchema = createMenuPushItemSchema("SAR");

    // Negative price
    expect(sarSchema.safeParse({ ...validBaseItem, price: -1.5 }).success).toBe(false);

    // 3 decimals for SAR (max 2)
    expect(sarSchema.safeParse({ ...validBaseItem, price: 10.123 }).success).toBe(false);

    // Missing externalItemId
    expect(sarSchema.safeParse({ ...validBaseItem, externalItemId: "  " }).success).toBe(false);

    // Invalid modifier minSelections > maxSelections
    const invalidModifiers = {
      ...validBaseItem,
      modifierGroups: [
        {
          externalGroupId: "MOD-BAD",
          name: { en: "Bad", ar: "خطأ" },
          minSelections: 3,
          maxSelections: 1,
          options: [],
        },
      ],
    };
    expect(sarSchema.safeParse(invalidModifiers).success).toBe(false);

    // Negative modifier option price
    const negativeOptionPrice = {
      ...validBaseItem,
      modifierGroups: [
        {
          externalGroupId: "MOD-NEG",
          name: { en: "Neg", ar: "سالب" },
          minSelections: 0,
          maxSelections: 1,
          options: [
            {
              externalOptionId: "OPT-NEG",
              name: { en: "Neg", ar: "سالب" },
              price: -0.5,
            },
          ],
        },
      ],
    };
    expect(sarSchema.safeParse(negativeOptionPrice).success).toBe(false);
  });
});
