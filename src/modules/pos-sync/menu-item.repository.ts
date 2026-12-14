import { Types, type AnyBulkWriteOperation, type ClientSession } from "mongoose";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import type { BilingualName } from "../../platform/tenant/merchant.model.js";
import {
  MenuItemModel,
  type MenuCategory,
  type MenuItemDocument,
  type MenuModifierGroup,
} from "./menu-item.model.js";
import {
  MenuSyncAuditModel,
  type MenuSyncAuditDocument,
  type RejectedMenuItemAudit,
} from "./menu-sync-audit.model.js";

export const MENU_BULK_WRITE_CHUNK_SIZE = 500;

export interface UpsertMenuItemRecord {
  externalItemId: string;
  category: MenuCategory;
  name: BilingualName;
  priceMinor: number;
  currency: SupportedCurrency;
  modifierGroups: MenuModifierGroup[];
  isAvailable: boolean;
  isDeleted: boolean;
}

export interface BulkUpsertResult {
  upsertedCount: number;
  matchedCount: number;
  modifiedCount: number;
}

export interface CreateMenuSyncAuditInput {
  merchantId: Types.ObjectId | string;
  branchId: Types.ObjectId | string;
  requestId: string;
  createdCount: number;
  updatedCount: number;
  softDeletedCount: number;
  rejectedCount: number;
  rejectedItems: RejectedMenuItemAudit[];
  completedAt: Date;
}

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

export const menuItemRepository = {
  async bulkUpsertItems(
    merchantId: Types.ObjectId | string,
    branchId: Types.ObjectId | string,
    items: readonly UpsertMenuItemRecord[],
    now: Date,
    session?: ClientSession,
    chunkSize: number = MENU_BULK_WRITE_CHUNK_SIZE,
  ): Promise<BulkUpsertResult> {
    if (items.length === 0) {
      return { upsertedCount: 0, matchedCount: 0, modifiedCount: 0 };
    }

    const merchantObjectId = toObjectId(merchantId);
    const branchObjectId = toObjectId(branchId);

    let upsertedCount = 0;
    let matchedCount = 0;
    let modifiedCount = 0;

    for (let offset = 0; offset < items.length; offset += chunkSize) {
      const chunk = items.slice(offset, offset + chunkSize);
      const operations: AnyBulkWriteOperation<MenuItemDocument>[] = chunk.map((item) => ({
        updateOne: {
          filter: {
            merchantId: merchantObjectId,
            branchId: branchObjectId,
            externalItemId: item.externalItemId,
          },
          update: {
            $set: {
              category: item.category,
              name: item.name,
              priceMinor: item.priceMinor,
              currency: item.currency,
              modifierGroups: item.modifierGroups,
              isAvailable: item.isAvailable,
              isDeleted: item.isDeleted,
              deletedAt: item.isDeleted ? now : null,
            },
            $setOnInsert: {
              merchantId: merchantObjectId,
              branchId: branchObjectId,
              externalItemId: item.externalItemId,
            },
          },
          upsert: true,
        },
      }));

      const result = await MenuItemModel.bulkWrite(operations, {
        ordered: false,
        ...(session ? { session } : {}),
      });

      upsertedCount += result.upsertedCount;
      matchedCount += result.matchedCount;
      modifiedCount += result.modifiedCount;
    }

    return { upsertedCount, matchedCount, modifiedCount };
  },

  async findActiveByBranch(
    merchantId: Types.ObjectId | string,
    branchId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<MenuItemDocument[]> {
    return MenuItemModel.find({
      merchantId: toObjectId(merchantId),
      branchId: toObjectId(branchId),
      isDeleted: false,
    })
      .sort({ externalItemId: 1 })
      .session(session ?? null)
      .exec();
  },

  async createSyncAudit(
    input: CreateMenuSyncAuditInput,
    session?: ClientSession,
  ): Promise<MenuSyncAuditDocument> {
    const doc = {
      merchantId: toObjectId(input.merchantId),
      branchId: toObjectId(input.branchId),
      requestId: input.requestId,
      createdCount: input.createdCount,
      updatedCount: input.updatedCount,
      softDeletedCount: input.softDeletedCount,
      rejectedCount: input.rejectedCount,
      rejectedItems: input.rejectedItems,
      completedAt: input.completedAt,
    };

    if (session) {
      const [created] = await MenuSyncAuditModel.create([doc], { session });
      if (!created) {
        throw new Error("Failed to persist menu sync audit record");
      }
      return created;
    }

    return MenuSyncAuditModel.create(doc);
  },
};
