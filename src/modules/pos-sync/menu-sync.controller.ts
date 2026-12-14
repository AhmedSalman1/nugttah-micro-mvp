import type { Request, Response } from "express";
import type { AuthenticatedMerchant } from "../../platform/auth/auth.types.js";
import { AppError } from "../../platform/errors/app-error.js";
import { sendEnvelope, type BilingualMessage } from "../../platform/http/envelope.js";
import { fromMinorUnits, type SupportedCurrency } from "../../platform/money/minor-units.js";
import type { BranchMenuParamsDto, MenuPushBodyDto } from "./menu-sync.schema.js";
import {
  menuSyncService as defaultMenuSyncService,
  type MenuSyncService,
} from "./menu-sync.service.js";

export interface MenuModifierOptionPublicDto {
  externalOptionId: string;
  name: BilingualMessage;
  price: number;
  isAvailable: boolean;
}

export interface MenuModifierGroupPublicDto {
  externalGroupId: string;
  name: BilingualMessage;
  minSelections: number;
  maxSelections: number;
  options: MenuModifierOptionPublicDto[];
}

export interface MenuItemPublicDto {
  externalItemId: string;
  category: {
    externalCategoryId: string;
    name: BilingualMessage;
  };
  name: BilingualMessage;
  price: number;
  currency: SupportedCurrency;
  isAvailable: boolean;
  modifierGroups: MenuModifierGroupPublicDto[];
  updatedAt: string;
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

export function createMenuSyncController(service: MenuSyncService = defaultMenuSyncService) {
  return {
    pushMenu: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const body = req.body as MenuPushBodyDto;

      const summary = await service.syncBranchMenu(merchant, body);

      sendEnvelope(
        res,
        200,
        {
          en: "Menu synchronized successfully",
          ar: "تمت مزامنة القائمة بنجاح",
        },
        summary,
      );
    },

    getBranchMenu: async (req: Request, res: Response): Promise<void> => {
      const merchant = requireMerchant(req);
      const params = req.params as unknown as BranchMenuParamsDto;

      const result = await service.getActiveBranchMenu(merchant, params.externalBranchId);

      const items: MenuItemPublicDto[] = result.items.map((item) => ({
        externalItemId: item.externalItemId,
        category: item.category,
        name: item.name,
        price: fromMinorUnits(item.priceMinor, item.currency),
        currency: item.currency,
        isAvailable: item.isAvailable,
        modifierGroups: item.modifierGroups.map((group) => ({
          externalGroupId: group.externalGroupId,
          name: group.name,
          minSelections: group.minSelections,
          maxSelections: group.maxSelections,
          options: group.options.map((opt) => ({
            externalOptionId: opt.externalOptionId,
            name: opt.name,
            price: fromMinorUnits(opt.priceMinor, item.currency),
            isAvailable: opt.isAvailable,
          })),
        })),
        updatedAt: item.updatedAt.toISOString(),
      }));

      sendEnvelope(
        res,
        200,
        {
          en: "Branch menu retrieved successfully",
          ar: "تم استرجاع قائمة الفرع بنجاح",
        },
        {
          branchId: result.branchId,
          externalBranchId: result.externalBranchId,
          currency: result.currency,
          itemCount: items.length,
          items,
        },
      );
    },
  };
}
