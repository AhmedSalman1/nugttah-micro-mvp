import type { AuthenticatedMerchant } from "../../platform/auth/auth.types.js";
import { AppError } from "../../platform/errors/app-error.js";
import { getCorrelationContext, updateCorrelationContext } from "../../platform/logging/logger.js";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import type { BilingualName } from "../../platform/tenant/merchant.model.js";
import { tenantRepository } from "../../platform/tenant/tenant.repository.js";
import type { MenuCategory, MenuModifierGroup } from "./menu-item.model.js";
import { menuItemRepository, type UpsertMenuItemRecord } from "./menu-item.repository.js";
import type { RejectedMenuItemAudit } from "./menu-sync-audit.model.js";
import {
  createMenuPushItemSchema,
  type MenuPushBodyDto,
  type ValidatedMenuPushItem,
} from "./menu-sync.schema.js";

export const MAX_REJECTED_ITEMS_AUDIT = 100;

export interface MenuSyncSummary {
  auditId: string;
  branchId: string;
  externalBranchId: string;
  currency: SupportedCurrency;
  createdCount: number;
  updatedCount: number;
  softDeletedCount: number;
  rejectedCount: number;
  rejectedItems: RejectedMenuItemAudit[];
  completedAt: string;
}

export interface BranchMenuItemInternal {
  externalItemId: string;
  category: MenuCategory;
  name: BilingualName;
  priceMinor: number;
  currency: SupportedCurrency;
  isAvailable: boolean;
  modifierGroups: MenuModifierGroup[];
  updatedAt: Date;
}

export interface ActiveBranchMenuInternal {
  branchId: string;
  externalBranchId: string;
  currency: SupportedCurrency;
  items: BranchMenuItemInternal[];
}

export interface MenuSyncServiceDependencies {
  tenantRepo?: Pick<typeof tenantRepository, "findActiveBranchByExternalId">;
  menuRepo?: Pick<
    typeof menuItemRepository,
    "bulkUpsertItems" | "findActiveByBranch" | "createSyncAudit"
  >;
  now?: () => Date;
}

function extractRawExternalItemId(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const value = (raw as Record<string, unknown>)["externalItemId"];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

export function createMenuSyncService(deps: MenuSyncServiceDependencies = {}) {
  const tenantRepo = deps.tenantRepo ?? tenantRepository;
  const menuRepo = deps.menuRepo ?? menuItemRepository;
  const nowFn = deps.now ?? (() => new Date());

  return {
    async syncBranchMenu(
      merchant: AuthenticatedMerchant,
      input: MenuPushBodyDto,
    ): Promise<MenuSyncSummary> {
      const branch = await tenantRepo.findActiveBranchByExternalId(
        merchant.merchantId,
        input.externalBranchId,
      );

      if (!branch) {
        throw AppError.notFound({
          en: "Branch not found",
          ar: "الفرع غير موجود",
        });
      }

      const branchId = branch._id.toString();
      updateCorrelationContext({ branchId });

      const requestId = getCorrelationContext()?.requestId ?? "unknown";
      const itemSchema = createMenuPushItemSchema(merchant.currency);

      const validatedItems: ValidatedMenuPushItem[] = [];
      const rejectedItems: RejectedMenuItemAudit[] = [];
      let rejectedCount = 0;

      for (let index = 0; index < input.items.length; index++) {
        const rawItem = input.items[index];
        const parsed = itemSchema.safeParse(rawItem);

        if (!parsed.success) {
          rejectedCount += 1;
          if (rejectedItems.length < MAX_REJECTED_ITEMS_AUDIT) {
            const externalItemId = extractRawExternalItemId(rawItem);
            const reason = parsed.error.issues
              .map((issue) =>
                issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
              )
              .join("; ");

            rejectedItems.push({
              index,
              ...(externalItemId ? { externalItemId } : {}),
              reason: reason || "Invalid menu item",
            });
          }
          continue;
        }

        validatedItems.push(parsed.data);
      }

      const completedAt = nowFn();

      if (rejectedCount > 0) {
        const audit = await menuRepo.createSyncAudit({
          merchantId: merchant.merchantId,
          branchId,
          requestId,
          createdCount: 0,
          updatedCount: 0,
          softDeletedCount: 0,
          rejectedCount,
          rejectedItems,
          completedAt,
        });

        throw AppError.badRequest(
          {
            en: "Menu sync batch rejected due to validation errors",
            ar: "تم رفض دفعة مزامنة القائمة بسبب أخطاء في التحقق من البيانات",
          },
          {
            auditId: audit._id.toString(),
            rejectedCount,
            rejectedItems,
          },
        );
      }

      // Deduplicate by externalItemId deterministically (last-write-wins)
      const dedupedByExternalId = new Map<string, UpsertMenuItemRecord>();
      for (const item of validatedItems) {
        dedupedByExternalId.set(item.externalItemId, {
          externalItemId: item.externalItemId,
          category: item.category,
          name: item.name,
          priceMinor: item.priceMinor,
          currency: merchant.currency,
          modifierGroups: item.modifierGroups,
          isAvailable: item.isAvailable,
          isDeleted: item.isDeleted,
        });
      }

      const activeItems: UpsertMenuItemRecord[] = [];
      const softDeletedItems: UpsertMenuItemRecord[] = [];
      for (const record of dedupedByExternalId.values()) {
        if (record.isDeleted) {
          softDeletedItems.push(record);
        } else {
          activeItems.push(record);
        }
      }

      const activeResult = await menuRepo.bulkUpsertItems(
        merchant.merchantId,
        branchId,
        activeItems,
        completedAt,
      );
      const softDeletedResult = await menuRepo.bulkUpsertItems(
        merchant.merchantId,
        branchId,
        softDeletedItems,
        completedAt,
      );

      const createdCount = activeResult.upsertedCount + softDeletedResult.upsertedCount;
      const updatedCount = activeResult.matchedCount;
      const softDeletedCount = softDeletedItems.length;

      const audit = await menuRepo.createSyncAudit({
        merchantId: merchant.merchantId,
        branchId,
        requestId,
        createdCount,
        updatedCount,
        softDeletedCount,
        rejectedCount: 0,
        rejectedItems: [],
        completedAt,
      });

      return {
        auditId: audit._id.toString(),
        branchId,
        externalBranchId: branch.externalBranchId,
        currency: merchant.currency,
        createdCount,
        updatedCount,
        softDeletedCount,
        rejectedCount: 0,
        rejectedItems: [],
        completedAt: completedAt.toISOString(),
      };
    },

    async getActiveBranchMenu(
      merchant: AuthenticatedMerchant,
      externalBranchId: string,
    ): Promise<ActiveBranchMenuInternal> {
      const branch = await tenantRepo.findActiveBranchByExternalId(
        merchant.merchantId,
        externalBranchId,
      );

      if (!branch) {
        throw AppError.notFound({
          en: "Branch not found",
          ar: "الفرع غير موجود",
        });
      }

      const branchId = branch._id.toString();
      updateCorrelationContext({ branchId });

      const docs = await menuRepo.findActiveByBranch(merchant.merchantId, branchId);

      return {
        branchId,
        externalBranchId: branch.externalBranchId,
        currency: merchant.currency,
        items: docs.map((doc) => ({
          externalItemId: doc.externalItemId,
          category: {
            externalCategoryId: doc.category.externalCategoryId,
            name: { en: doc.category.name.en, ar: doc.category.name.ar },
          },
          name: { en: doc.name.en, ar: doc.name.ar },
          priceMinor: doc.priceMinor,
          currency: doc.currency,
          isAvailable: doc.isAvailable,
          modifierGroups: doc.modifierGroups.map((group) => ({
            externalGroupId: group.externalGroupId,
            name: { en: group.name.en, ar: group.name.ar },
            minSelections: group.minSelections,
            maxSelections: group.maxSelections,
            options: group.options.map((opt) => ({
              externalOptionId: opt.externalOptionId,
              name: { en: opt.name.en, ar: opt.name.ar },
              priceMinor: opt.priceMinor,
              isAvailable: opt.isAvailable,
            })),
          })),
          updatedAt: doc.updatedAt,
        })),
      };
    },
  };
}

export type MenuSyncService = ReturnType<typeof createMenuSyncService>;
export const menuSyncService: MenuSyncService = createMenuSyncService();
