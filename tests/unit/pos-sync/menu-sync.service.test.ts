import { Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedMerchant } from "../../../src/platform/auth/auth.types.js";
import { AppError } from "../../../src/platform/errors/app-error.js";
import { runWithCorrelationContext } from "../../../src/platform/logging/logger.js";
import type { BranchDocument } from "../../../src/platform/tenant/branch.model.js";
import {
  createMenuSyncService,
  MAX_REJECTED_ITEMS_AUDIT,
} from "../../../src/modules/pos-sync/menu-sync.service.js";
import type {
  BulkUpsertResult,
  CreateMenuSyncAuditInput,
  UpsertMenuItemRecord,
} from "../../../src/modules/pos-sync/menu-item.repository.js";

function makeMerchant(currency: "SAR" | "KWD" | "AED" = "SAR"): AuthenticatedMerchant {
  return {
    merchantId: new Types.ObjectId().toString(),
    name: { en: "Test Merchant", ar: "تاجر تجريبي" },
    currency,
    cashbackRateBps: 500,
  };
}

function makeBranch(merchantId: string, externalBranchId = "BR-01"): BranchDocument {
  return {
    _id: new Types.ObjectId(),
    merchantId: new Types.ObjectId(merchantId),
    externalBranchId,
    name: { en: "Branch 1", ar: "فرع 1" },
    isActive: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  } as unknown as BranchDocument;
}

function makeRawItem(externalItemId: string, overrides: Record<string, unknown> = {}) {
  return {
    externalItemId,
    category: {
      externalCategoryId: "CAT-1",
      name: { en: "Mains", ar: "الرئيسية" },
    },
    name: { en: `Item ${externalItemId}`, ar: `صنف ${externalItemId}` },
    price: 25.5,
    ...overrides,
  };
}

describe("pos-sync menu-sync.service", () => {
  it("throws 404 when branch is not found for the authenticated merchant", async () => {
    const merchant = makeMerchant();
    const service = createMenuSyncService({
      tenantRepo: {
        findActiveBranchByExternalId: vi.fn().mockResolvedValue(null),
      },
      menuRepo: {
        bulkUpsertItems: vi.fn(),
        findActiveByBranch: vi.fn(),
        createSyncAudit: vi.fn(),
      },
    });

    await expect(
      service.syncBranchMenu(merchant, {
        externalBranchId: "UNKNOWN-BR",
        items: [makeRawItem("I-1")],
      }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("rejects all-or-nothing on invalid item, caps rejectedItems at 100, persists audit, and skips menu_items writes", async () => {
    const merchant = makeMerchant("SAR");
    const branch = makeBranch(merchant.merchantId);
    const auditId = new Types.ObjectId();
    const fixedNow = new Date("2026-12-14T10:00:00.000Z");

    const bulkUpsertItems = vi.fn();
    const createSyncAudit = vi.fn().mockResolvedValue({
      _id: auditId,
    });

    const service = createMenuSyncService({
      tenantRepo: {
        findActiveBranchByExternalId: vi.fn().mockResolvedValue(branch),
      },
      menuRepo: {
        bulkUpsertItems,
        findActiveByBranch: vi.fn(),
        createSyncAudit,
      },
      now: () => fixedNow,
    });

    // 1 valid item + 105 invalid items (tests bounding at 100)
    const items = [
      makeRawItem("VALID-1"),
      ...Array.from({ length: 105 }, (_, i) => makeRawItem(`BAD-${i}`, { price: -1 })),
    ];

    let caughtError: unknown;
    await runWithCorrelationContext({ requestId: "req-test-reject" }, async () => {
      try {
        await service.syncBranchMenu(merchant, {
          externalBranchId: branch.externalBranchId,
          items,
        });
      } catch (err) {
        caughtError = err;
      }
    });

    expect(caughtError).toBeInstanceOf(AppError);
    const appErr = caughtError as AppError;
    expect(appErr.statusCode).toBe(400);
    expect(bulkUpsertItems).not.toHaveBeenCalled();

    expect(createSyncAudit).toHaveBeenCalledTimes(1);
    const auditInput = createSyncAudit.mock.calls[0]?.[0] as CreateMenuSyncAuditInput;
    expect(auditInput.requestId).toBe("req-test-reject");
    expect(auditInput.createdCount).toBe(0);
    expect(auditInput.updatedCount).toBe(0);
    expect(auditInput.softDeletedCount).toBe(0);
    expect(auditInput.rejectedCount).toBe(105);
    expect(auditInput.rejectedItems).toHaveLength(MAX_REJECTED_ITEMS_AUDIT);
    expect(auditInput.rejectedItems[0]).toMatchObject({
      index: 1,
      externalItemId: "BAD-0",
    });
  });

  it("deduplicates by externalItemId (last-write-wins), partitions active vs softDeleted, and computes exact counts", async () => {
    const merchant = makeMerchant("SAR");
    const branch = makeBranch(merchant.merchantId);
    const auditId = new Types.ObjectId();
    const fixedNow = new Date("2026-12-14T11:00:00.000Z");

    const capturedBatches: UpsertMenuItemRecord[][] = [];
    const bulkUpsertItems = vi.fn(
      (
        _merchantId: unknown,
        _branchId: unknown,
        items: readonly UpsertMenuItemRecord[],
      ): Promise<BulkUpsertResult> => {
        capturedBatches.push([...items]);
        // First call: activeItems (2 items: 1 created, 1 updated)
        if (capturedBatches.length === 1) {
          return Promise.resolve({ upsertedCount: 1, matchedCount: 1, modifiedCount: 1 });
        }
        // Second call: softDeletedItems (1 existing item soft-deleted)
        return Promise.resolve({ upsertedCount: 0, matchedCount: 1, modifiedCount: 1 });
      },
    );

    const createSyncAudit = vi.fn().mockResolvedValue({
      _id: auditId,
    });

    const service = createMenuSyncService({
      tenantRepo: {
        findActiveBranchByExternalId: vi.fn().mockResolvedValue(branch),
      },
      menuRepo: {
        bulkUpsertItems,
        findActiveByBranch: vi.fn(),
        createSyncAudit,
      },
      now: () => fixedNow,
    });

    const summary = await runWithCorrelationContext({ requestId: "req-sync-ok" }, () =>
      service.syncBranchMenu(merchant, {
        externalBranchId: branch.externalBranchId,
        items: [
          makeRawItem("ITEM-1", { price: 10 }),
          makeRawItem("ITEM-1", { price: 12.5 }), // duplicate -> last-write-wins (1250)
          makeRawItem("ITEM-2", { isDeleted: false }),
          makeRawItem("ITEM-3", { isDeleted: true }),
        ],
      }),
    );

    expect(capturedBatches).toHaveLength(2);
    expect(capturedBatches[0]).toHaveLength(2);
    expect(capturedBatches[0]?.find((i) => i.externalItemId === "ITEM-1")?.priceMinor).toBe(1250);
    expect(capturedBatches[1]).toHaveLength(1);
    expect(capturedBatches[1]?.[0]?.externalItemId).toBe("ITEM-3");
    expect(capturedBatches[1]?.[0]?.isDeleted).toBe(true);

    expect(summary).toEqual({
      auditId: auditId.toString(),
      branchId: branch._id.toString(),
      externalBranchId: branch.externalBranchId,
      currency: "SAR",
      createdCount: 1,
      updatedCount: 1,
      softDeletedCount: 1,
      rejectedCount: 0,
      rejectedItems: [],
      completedAt: fixedNow.toISOString(),
    });
  });

  it("does not double-count a brand-new item pushed with isDeleted: true in both createdCount and softDeletedCount", async () => {
    const merchant = makeMerchant("SAR");
    const branch = makeBranch(merchant.merchantId);
    const auditId = new Types.ObjectId();
    const fixedNow = new Date("2026-12-14T11:30:00.000Z");

    const bulkUpsertItems = vi
      .fn()
      .mockResolvedValueOnce({ upsertedCount: 0, matchedCount: 0, modifiedCount: 0 })
      .mockResolvedValueOnce({ upsertedCount: 1, matchedCount: 0, modifiedCount: 0 });
    const createSyncAudit = vi.fn().mockResolvedValue({ _id: auditId });

    const service = createMenuSyncService({
      tenantRepo: {
        findActiveBranchByExternalId: vi.fn().mockResolvedValue(branch),
      },
      menuRepo: {
        bulkUpsertItems,
        findActiveByBranch: vi.fn(),
        createSyncAudit,
      },
      now: () => fixedNow,
    });

    const summary = await runWithCorrelationContext({ requestId: "req-new-soft-del" }, () =>
      service.syncBranchMenu(merchant, {
        externalBranchId: branch.externalBranchId,
        items: [makeRawItem("ITEM-NEW-DELETED", { isDeleted: true })],
      }),
    );

    expect(summary.createdCount).toBe(0);
    expect(summary.updatedCount).toBe(0);
    expect(summary.softDeletedCount).toBe(1);
  });

  it("getActiveBranchMenu throws 404 when branch is not found and maps active items when found", async () => {
    const merchant = makeMerchant("KWD");
    const branch = makeBranch(merchant.merchantId, "BR-KWT-01");
    const updatedAt = new Date("2026-12-14T12:00:00.000Z");

    const notFoundService = createMenuSyncService({
      tenantRepo: {
        findActiveBranchByExternalId: vi.fn().mockResolvedValue(null),
      },
      menuRepo: {
        bulkUpsertItems: vi.fn(),
        findActiveByBranch: vi.fn(),
        createSyncAudit: vi.fn(),
      },
    });

    await expect(notFoundService.getActiveBranchMenu(merchant, "BR-MISSING")).rejects.toMatchObject(
      {
        statusCode: 404,
      },
    );

    const findActiveByBranch = vi.fn().mockResolvedValue([
      {
        externalItemId: "ITEM-KWT-1",
        category: {
          externalCategoryId: "CAT-DRINKS",
          name: { en: "Drinks", ar: "المشروبات" },
        },
        name: { en: "Arabic Coffee", ar: "قهوة عربية" },
        priceMinor: 1250,
        currency: "KWD",
        isAvailable: true,
        modifierGroups: [
          {
            externalGroupId: "MOD-SIZE",
            name: { en: "Size", ar: "الحجم" },
            minSelections: 1,
            maxSelections: 1,
            options: [
              {
                externalOptionId: "OPT-LARGE",
                name: { en: "Large", ar: "كبير" },
                priceMinor: 250,
                isAvailable: true,
              },
            ],
          },
        ],
        updatedAt,
      },
    ]);

    const service = createMenuSyncService({
      tenantRepo: {
        findActiveBranchByExternalId: vi.fn().mockResolvedValue(branch),
      },
      menuRepo: {
        bulkUpsertItems: vi.fn(),
        findActiveByBranch,
        createSyncAudit: vi.fn(),
      },
    });

    const result = await service.getActiveBranchMenu(merchant, "BR-KWT-01");
    expect(findActiveByBranch).toHaveBeenCalledWith(merchant.merchantId, branch._id.toString());
    expect(result).toEqual({
      branchId: branch._id.toString(),
      externalBranchId: "BR-KWT-01",
      currency: "KWD",
      items: [
        {
          externalItemId: "ITEM-KWT-1",
          category: {
            externalCategoryId: "CAT-DRINKS",
            name: { en: "Drinks", ar: "المشروبات" },
          },
          name: { en: "Arabic Coffee", ar: "قهوة عربية" },
          priceMinor: 1250,
          currency: "KWD",
          isAvailable: true,
          modifierGroups: [
            {
              externalGroupId: "MOD-SIZE",
              name: { en: "Size", ar: "الحجم" },
              minSelections: 1,
              maxSelections: 1,
              options: [
                {
                  externalOptionId: "OPT-LARGE",
                  name: { en: "Large", ar: "كبير" },
                  priceMinor: 250,
                  isAvailable: true,
                },
              ],
            },
          ],
          updatedAt,
        },
      ],
    });
  });
});
