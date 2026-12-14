import { z } from "zod";
import {
  createCurrencyAmountSchema,
  type SupportedCurrency,
} from "../../platform/money/minor-units.js";

export const MAX_MENU_PUSH_ITEMS = 5000;
export const MAX_MODIFIER_GROUPS_PER_ITEM = 20;
export const MAX_OPTIONS_PER_MODIFIER_GROUP = 50;

export const bilingualNameZodSchema = z.object({
  en: z.string().trim().min(1, "English name is required").max(200),
  ar: z.string().trim().min(1, "Arabic name is required").max(200),
});

export const menuCategoryZodSchema = z.object({
  externalCategoryId: z.string().trim().min(1, "externalCategoryId is required").max(128),
  name: bilingualNameZodSchema,
});

export const menuPushBodySchema = z.object({
  externalBranchId: z.string().trim().min(1, "externalBranchId is required").max(128),
  items: z
    .array(z.unknown())
    .min(1, "items must contain at least one item")
    .max(MAX_MENU_PUSH_ITEMS, `items cannot exceed ${MAX_MENU_PUSH_ITEMS} per request`),
});

export type MenuPushBodyDto = z.infer<typeof menuPushBodySchema>;

export const branchMenuParamsSchema = z.object({
  externalBranchId: z.string().trim().min(1, "externalBranchId is required").max(128),
});

export type BranchMenuParamsDto = z.infer<typeof branchMenuParamsSchema>;

export interface ValidatedMenuModifierOption {
  externalOptionId: string;
  name: { en: string; ar: string };
  priceMinor: number;
  isAvailable: boolean;
}

export interface ValidatedMenuModifierGroup {
  externalGroupId: string;
  name: { en: string; ar: string };
  minSelections: number;
  maxSelections: number;
  options: ValidatedMenuModifierOption[];
}

export interface ValidatedMenuPushItem {
  externalItemId: string;
  category: {
    externalCategoryId: string;
    name: { en: string; ar: string };
  };
  name: { en: string; ar: string };
  priceMinor: number;
  isAvailable: boolean;
  isDeleted: boolean;
  modifierGroups: ValidatedMenuModifierGroup[];
}

export function createMenuPushItemSchema(
  currency: SupportedCurrency,
): z.ZodType<ValidatedMenuPushItem> {
  const priceSchema = createCurrencyAmountSchema(currency, { allowNegative: false });

  const modifierOptionSchema = z
    .object({
      externalOptionId: z.string().trim().min(1, "externalOptionId is required").max(128),
      name: bilingualNameZodSchema,
      price: priceSchema,
      isAvailable: z.boolean().optional().default(true),
    })
    .transform((opt): ValidatedMenuModifierOption => ({
      externalOptionId: opt.externalOptionId,
      name: opt.name,
      priceMinor: opt.price,
      isAvailable: opt.isAvailable,
    }));

  const modifierGroupSchema = z
    .object({
      externalGroupId: z.string().trim().min(1, "externalGroupId is required").max(128),
      name: bilingualNameZodSchema,
      minSelections: z.number().int().min(0, "minSelections must be >= 0"),
      maxSelections: z.number().int().min(0, "maxSelections must be >= 0"),
      options: z
        .array(modifierOptionSchema)
        .max(
          MAX_OPTIONS_PER_MODIFIER_GROUP,
          `options cannot exceed ${MAX_OPTIONS_PER_MODIFIER_GROUP} per modifier group`,
        ),
    })
    .refine((group) => group.maxSelections >= group.minSelections, {
      message: "maxSelections must be greater than or equal to minSelections",
      path: ["maxSelections"],
    });

  return z
    .object({
      externalItemId: z.string().trim().min(1, "externalItemId is required").max(128),
      category: menuCategoryZodSchema,
      name: bilingualNameZodSchema,
      price: priceSchema,
      isAvailable: z.boolean().optional().default(true),
      isDeleted: z.boolean().optional().default(false),
      modifierGroups: z
        .array(modifierGroupSchema)
        .max(
          MAX_MODIFIER_GROUPS_PER_ITEM,
          `modifierGroups cannot exceed ${MAX_MODIFIER_GROUPS_PER_ITEM} per item`,
        )
        .optional()
        .default([]),
    })
    .transform((item): ValidatedMenuPushItem => ({
      externalItemId: item.externalItemId,
      category: item.category,
      name: item.name,
      priceMinor: item.price,
      isAvailable: item.isAvailable,
      isDeleted: item.isDeleted,
      modifierGroups: item.modifierGroups,
    }));
}
