import { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ORDER_CREATED_OUTBOX_TYPE, ordersFacade } from "../../../src/modules/orders/index.js";
import { OrderModel } from "../../../src/modules/orders/order.model.js";
import { buildOrdersWiserPipeline } from "../../../src/modules/orders/order.repository.js";
import { walletLedgerFacade } from "../../../src/modules/wallet-ledger/index.js";
import { LedgerEntryModel } from "../../../src/modules/wallet-ledger/ledger-entry.model.js";
import { buildLoyaltyLedgerWiserPipeline } from "../../../src/modules/wallet-ledger/ledger.repository.js";
import { DailyAnalyticsModel } from "../../../src/modules/wiser-analytics/daily-analytics.model.js";
import { dailyAnalyticsRepository } from "../../../src/modules/wiser-analytics/daily-analytics.repository.js";
import { wiserRollupService } from "../../../src/modules/wiser-analytics/index.js";
import { sha256Hex } from "../../../src/platform/auth/token-hash.util.js";
import { connectMongo, disconnectMongo } from "../../../src/platform/database/mongo.client.js";
import { createLogger } from "../../../src/platform/logging/logger.js";
import { OutboxJobModel } from "../../../src/platform/outbox/outbox.model.js";
import { OutboxRunner } from "../../../src/platform/outbox/outbox.runner.js";
import { BranchModel } from "../../../src/platform/tenant/branch.model.js";
import { MerchantModel } from "../../../src/platform/tenant/merchant.model.js";

const TEST_MONGODB_URI =
  process.env["MONGODB_TEST_URI"] ??
  "mongodb://localhost:27017/nugttah_test?replicaSet=rs0&directConnection=true";

function explainUsesIndexScanWithoutCollscan(explainOutput: unknown): boolean {
  const serialized = JSON.stringify(explainOutput);
  return serialized.includes('"IXSCAN"') && !serialized.includes('"COLLSCAN"');
}

function explainUsesIndexScanWithoutBlockingSort(explainOutput: unknown): boolean {
  const serialized = JSON.stringify(explainOutput);
  return (
    serialized.includes('"IXSCAN"') &&
    !serialized.includes('"COLLSCAN"') &&
    !serialized.includes('"stage":"SORT"')
  );
}

function extractTotalDocsExamined(explainOutput: unknown): number {
  if (typeof explainOutput !== "object" || explainOutput === null) {
    throw new Error("Expected explain output object");
  }
  const record = explainOutput as Record<string, unknown>;
  const directStats = record["executionStats"];
  if (typeof directStats === "object" && directStats !== null) {
    const examined = (directStats as Record<string, unknown>)["totalDocsExamined"];
    if (typeof examined === "number") {
      return examined;
    }
  }
  const stages = record["stages"];
  if (Array.isArray(stages)) {
    for (const stage of stages) {
      if (typeof stage === "object" && stage !== null) {
        const cursor = (stage as Record<string, unknown>)["$cursor"];
        if (typeof cursor === "object" && cursor !== null) {
          const cursorStats = (cursor as Record<string, unknown>)["executionStats"];
          if (typeof cursorStats === "object" && cursorStats !== null) {
            const examined = (cursorStats as Record<string, unknown>)["totalDocsExamined"];
            if (typeof examined === "number") {
              return examined;
            }
          }
        }
      }
    }
  }
  throw new Error("Could not locate executionStats.totalDocsExamined in explain output");
}

describe("T006 Integration: Wiser Daily UTC Rollups, Facades & Background Worker", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });

  let merchantAId: Types.ObjectId;
  let merchantBId: Types.ObjectId;
  let merchantKwdId: Types.ObjectId;
  let merchantInactiveId: Types.ObjectId;
  let branchA1Id: Types.ObjectId;
  let branchA2Id: Types.ObjectId;
  let branchB1Id: Types.ObjectId;
  let branchKwd1Id: Types.ObjectId;

  beforeAll(async () => {
    await connectMongo(TEST_MONGODB_URI, "test");
    await Promise.all([
      MerchantModel.syncIndexes(),
      BranchModel.syncIndexes(),
      OrderModel.syncIndexes(),
      LedgerEntryModel.syncIndexes(),
      DailyAnalyticsModel.syncIndexes(),
      OutboxJobModel.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await Promise.all([
      MerchantModel.deleteMany({}),
      BranchModel.deleteMany({}),
      OrderModel.deleteMany({}),
      LedgerEntryModel.collection.deleteMany({}),
      DailyAnalyticsModel.deleteMany({}),
      OutboxJobModel.deleteMany({}),
    ]);

    const [merchantA, merchantB, merchantKwd, merchantInactive] = await MerchantModel.create([
      {
        name: { en: "Riyadh Roasters", ar: "محمصة الرياض" },
        currency: "SAR",
        cashbackRateBps: 1000,
        posTokenHash: sha256Hex("pos_token_t006_merchant_a"),
        isActive: true,
      },
      {
        name: { en: "Jeddah Bakery", ar: "مخبز جدة" },
        currency: "SAR",
        cashbackRateBps: 500,
        posTokenHash: sha256Hex("pos_token_t006_merchant_b"),
        isActive: true,
      },
      {
        name: { en: "Kuwait Cafe", ar: "مقهى الكويت" },
        currency: "KWD",
        cashbackRateBps: 1000,
        posTokenHash: sha256Hex("pos_token_t006_merchant_kwd"),
        isActive: true,
      },
      {
        name: { en: "Inactive Diner", ar: "مطعم غير نشط" },
        currency: "AED",
        cashbackRateBps: 500,
        posTokenHash: sha256Hex("pos_token_t006_merchant_inactive"),
        isActive: false,
      },
    ]);

    if (!merchantA || !merchantB || !merchantKwd || !merchantInactive) {
      throw new Error("Failed to seed test merchants");
    }

    merchantAId = merchantA._id;
    merchantBId = merchantB._id;
    merchantKwdId = merchantKwd._id;
    merchantInactiveId = merchantInactive._id;

    const [branchA1, branchA2, branchB1, branchKwd1] = await BranchModel.create([
      {
        merchantId: merchantAId,
        externalBranchId: "BR-A1",
        name: { en: "Olaya Branch", ar: "فرع العليا" },
        isActive: true,
      },
      {
        merchantId: merchantAId,
        externalBranchId: "BR-A2",
        name: { en: "Malqa Branch", ar: "فرع الملقا" },
        isActive: true,
      },
      {
        merchantId: merchantBId,
        externalBranchId: "BR-B1",
        name: { en: "Tahlia Branch", ar: "فرع التحلية" },
        isActive: true,
      },
      {
        merchantId: merchantKwdId,
        externalBranchId: "BR-KW1",
        name: { en: "Salmiya Branch", ar: "فرع السالمية" },
        isActive: true,
      },
    ]);

    if (!branchA1 || !branchA2 || !branchB1 || !branchKwd1) {
      throw new Error("Failed to seed test branches");
    }

    branchA1Id = branchA1._id;
    branchA2Id = branchA2._id;
    branchB1Id = branchB1._id;
    branchKwd1Id = branchKwd1._id;
  });

  afterAll(async () => {
    await disconnectMongo();
  });

  it("rolls up multi-branch closed orders, deduplicated cross-branch repeat customers, anonymous orders, voided/refunded exclusions, and ledger-exact loyalty figures (AC1–AC3, AC8)", async () => {
    const targetDay = "2026-05-14";
    const now = new Date("2026-05-15T01:00:00.000Z");

    // Seed Merchant A orders on 2026-05-14
    await OrderModel.create([
      // Branch A1: Customer 1 (order 1 of 2 at A1 -> repeat at A1 and merchant)
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-A-1",
        customerPhone: "+966500000001",
        items: [
          {
            externalItemId: "LATTE",
            name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
            unitPriceMinor: 2000,
            quantity: 2,
            lineTotalMinor: 4000,
          },
          {
            externalItemId: "CROISSANT",
            name: { en: "Butter Croissant", ar: "كرواسون بالزبدة" },
            unitPriceMinor: 1500,
            quantity: 1,
            lineTotalMinor: 1500,
          },
        ],
        grossTotalMinor: 5500,
        discountMinor: 500,
        walletRedeemedMinor: 1000,
        netPaidMinor: 4000,
        cashbackEarnedMinor: 400,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T08:00:00.000Z"),
      },
      // Branch A1: Customer 1 (order 2 of 2 at A1)
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-A-2",
        customerPhone: "+966500000001",
        items: [
          {
            externalItemId: "LATTE",
            name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
            unitPriceMinor: 2000,
            quantity: 1,
            lineTotalMinor: 2000,
          },
        ],
        grossTotalMinor: 2000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 2000,
        cashbackEarnedMinor: 200,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T11:00:00.000Z"),
      },
      // Branch A1: Customer 2 (1 order at A1, 1 order at A2 -> unique at each branch, repeat at merchant level!)
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-A-3",
        customerPhone: "+966500000002",
        items: [
          {
            externalItemId: "ESPRESSO",
            name: { en: "Espresso", ar: "إسبريسو" },
            unitPriceMinor: 1200,
            quantity: 1,
            lineTotalMinor: 1200,
          },
        ],
        grossTotalMinor: 1200,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 1200,
        cashbackEarnedMinor: 120,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T12:00:00.000Z"),
      },
      // Branch A1: Anonymous order (excluded from customer counts, included in sales/orders)
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-A-ANON",
        customerPhone: null,
        items: [
          {
            externalItemId: "CROISSANT",
            name: { en: "Butter Croissant", ar: "كرواسون بالزبدة" },
            unitPriceMinor: 1500,
            quantity: 2,
            lineTotalMinor: 3000,
          },
        ],
        grossTotalMinor: 3000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 3000,
        cashbackEarnedMinor: 0,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T13:00:00.000Z"),
      },
      // Branch A1: Voided order (MUST be excluded)
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-A-VOIDED",
        customerPhone: "+966500000099",
        items: [
          {
            externalItemId: "LATTE",
            name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
            unitPriceMinor: 2000,
            quantity: 5,
            lineTotalMinor: 10000,
          },
        ],
        grossTotalMinor: 10000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 10000,
        cashbackEarnedMinor: 1000,
        currency: "SAR",
        status: "voided",
        completedAt: new Date("2026-05-14T14:00:00.000Z"),
      },
      // Branch A2: Customer 2 (2nd order across merchant)
      {
        merchantId: merchantAId,
        branchId: branchA2Id,
        externalOrderId: "ORD-A-4",
        customerPhone: "+966500000002",
        items: [
          {
            externalItemId: "LATTE",
            name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
            unitPriceMinor: 2000,
            quantity: 1,
            lineTotalMinor: 2000,
          },
        ],
        grossTotalMinor: 2000,
        discountMinor: 0,
        walletRedeemedMinor: 500,
        netPaidMinor: 1500,
        cashbackEarnedMinor: 150,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T16:00:00.000Z"),
      },
      // Branch A2: Refunded order (MUST be excluded)
      {
        merchantId: merchantAId,
        branchId: branchA2Id,
        externalOrderId: "ORD-A-REFUNDED",
        customerPhone: "+966500000088",
        items: [
          {
            externalItemId: "ESPRESSO",
            name: { en: "Espresso", ar: "إسبريسو" },
            unitPriceMinor: 1200,
            quantity: 3,
            lineTotalMinor: 3600,
          },
        ],
        grossTotalMinor: 3600,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 3600,
        cashbackEarnedMinor: 360,
        currency: "SAR",
        status: "refunded",
        completedAt: new Date("2026-05-14T17:00:00.000Z"),
      },
      // Merchant B order on the same day (MUST NEVER leak into Merchant A)
      {
        merchantId: merchantBId,
        branchId: branchB1Id,
        externalOrderId: "ORD-B-1",
        customerPhone: "+966500000001",
        items: [
          {
            externalItemId: "LATTE",
            name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
            unitPriceMinor: 5000,
            quantity: 10,
            lineTotalMinor: 50000,
          },
        ],
        grossTotalMinor: 50000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 50000,
        cashbackEarnedMinor: 2500,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T15:00:00.000Z"),
      },
    ]);

    // Seed Merchant A ledger_entries on 2026-05-14 (paired customer_wallet + merchant_liability)
    // Total cashback_earn = 400 + 200 + 120 + 150 = 870
    // Reconciliation adjustment = -70 (net cashbackIssuedMinor = 800)
    // Total wallet_redeem = 1000 + 500 = 1500
    await LedgerEntryModel.create([
      {
        merchantId: merchantAId,
        transactionGroupId: "tx-1",
        accountType: "customer_wallet",
        customerPhone: "+966500000001",
        type: "cashback_earn",
        reason: "Order earn",
        referenceId: "ORD-A-1",
        amountMinor: 400,
        balanceAfterMinor: 400,
        currency: "SAR",
        createdAt: new Date("2026-05-14T08:00:00.000Z"),
      },
      {
        merchantId: merchantAId,
        transactionGroupId: "tx-1",
        accountType: "merchant_liability",
        customerPhone: null,
        type: "cashback_earn",
        reason: "Order earn",
        referenceId: "ORD-A-1",
        amountMinor: -400,
        balanceAfterMinor: -400,
        currency: "SAR",
        createdAt: new Date("2026-05-14T08:00:00.000Z"),
      },
      {
        merchantId: merchantAId,
        transactionGroupId: "tx-2",
        accountType: "customer_wallet",
        customerPhone: "+966500000001",
        type: "cashback_earn",
        reason: "Order earn",
        referenceId: "ORD-A-2",
        amountMinor: 470,
        balanceAfterMinor: 870,
        currency: "SAR",
        createdAt: new Date("2026-05-14T16:00:00.000Z"),
      },
      {
        merchantId: merchantAId,
        transactionGroupId: "tx-3",
        accountType: "customer_wallet",
        customerPhone: "+966500000001",
        type: "wallet_redeem",
        reason: "Wallet hold confirmed",
        referenceId: "HOLD-1",
        amountMinor: -1500,
        balanceAfterMinor: 0,
        currency: "SAR",
        createdAt: new Date("2026-05-14T16:30:00.000Z"),
      },
      {
        merchantId: merchantAId,
        transactionGroupId: "tx-4",
        accountType: "customer_wallet",
        customerPhone: "+966500000001",
        type: "reconciliation_adjustment",
        reason: "Reconciliation clawback",
        referenceId: "REP-1",
        amountMinor: -70,
        balanceAfterMinor: 0,
        currency: "SAR",
        createdAt: new Date("2026-05-14T18:00:00.000Z"),
      },
      // Merchant B ledger entry (MUST NEVER leak into Merchant A)
      {
        merchantId: merchantBId,
        transactionGroupId: "tx-b-1",
        accountType: "customer_wallet",
        customerPhone: "+966500000001",
        type: "cashback_earn",
        reason: "Merchant B earn",
        referenceId: "ORD-B-1",
        amountMinor: 9999,
        balanceAfterMinor: 9999,
        currency: "SAR",
        createdAt: new Date("2026-05-14T15:00:00.000Z"),
      },
    ]);

    const rollupResult = await wiserRollupService.rollupMerchantDay(merchantAId, targetDay, now);
    expect(rollupResult).toEqual({
      merchantId: merchantAId.toString(),
      dateUtc: targetDay,
      branchRollupsCount: 2,
      staleBranchRollupsDeleted: 0,
      merchantOrderCount: 5,
      computedAt: now,
    });

    const docs = await dailyAnalyticsRepository.findByDateRange({
      merchantId: merchantAId,
      startDateUtc: targetDay,
      endDateUtc: targetDay,
    });
    expect(docs).toHaveLength(3);

    const branchA1Doc = docs.find((d) => d.branchId?.equals(branchA1Id));
    const branchA2Doc = docs.find((d) => d.branchId?.equals(branchA2Id));
    const merchantDoc = docs.find((d) => d.branchId === null);

    expect(branchA1Doc).toBeDefined();
    expect(branchA1Doc).toMatchObject({
      dateUtc: targetDay,
      orderCount: 4,
      grossSalesMinor: 11700,
      netPaidMinor: 10200,
      uniqueCustomersCount: 2,
      repeatCustomersCount: 1,
      cashbackIssuedMinor: 720,
      cashbackRedeemedMinor: 1000,
    });
    expect(branchA1Doc?.itemStats).toMatchObject([
      {
        externalItemId: "LATTE",
        name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
        unitsSold: 3,
        grossRevenueMinor: 6000,
      },
      {
        externalItemId: "CROISSANT",
        name: { en: "Butter Croissant", ar: "كرواسون بالزبدة" },
        unitsSold: 3,
        grossRevenueMinor: 4500,
      },
      {
        externalItemId: "ESPRESSO",
        name: { en: "Espresso", ar: "إسبريسو" },
        unitsSold: 1,
        grossRevenueMinor: 1200,
      },
    ]);

    expect(branchA2Doc).toBeDefined();
    expect(branchA2Doc).toMatchObject({
      dateUtc: targetDay,
      orderCount: 1,
      grossSalesMinor: 2000,
      netPaidMinor: 1500,
      uniqueCustomersCount: 1,
      repeatCustomersCount: 0,
      cashbackIssuedMinor: 150,
      cashbackRedeemedMinor: 500,
    });

    // Merchant-level doc has deduplicated customer counts (both Customer 1 and Customer 2 have 2 orders!)
    // and ledger-exact cashbackIssuedMinor (870 - 70 = 800) and cashbackRedeemedMinor (1500)
    expect(merchantDoc).toBeDefined();
    expect(merchantDoc).toMatchObject({
      dateUtc: targetDay,
      orderCount: 5,
      grossSalesMinor: 13700,
      netPaidMinor: 11700,
      uniqueCustomersCount: 2,
      repeatCustomersCount: 2,
      cashbackIssuedMinor: 800,
      cashbackRedeemedMinor: 1500,
    });
    expect(merchantDoc?.itemStats).toMatchObject([
      {
        externalItemId: "LATTE",
        name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
        unitsSold: 4,
        grossRevenueMinor: 8000,
      },
      {
        externalItemId: "CROISSANT",
        name: { en: "Butter Croissant", ar: "كرواسون بالزبدة" },
        unitsSold: 3,
        grossRevenueMinor: 4500,
      },
      {
        externalItemId: "ESPRESSO",
        name: { en: "Espresso", ar: "إسبريسو" },
        unitsSold: 1,
        grossRevenueMinor: 1200,
      },
    ]);

    // Verify Merchant B has zero daily_analytics docs created by Merchant A's rollup
    const merchantBDocs = await dailyAnalyticsRepository.findByDateRange({
      merchantId: merchantBId,
      startDateUtc: targetDay,
      endDateUtc: targetDay,
    });
    expect(merchantBDocs).toHaveLength(0);
  });

  it("is strictly idempotent on re-run and cleans up stale branch rollups when a branch's orders are voided (AC4)", async () => {
    const targetDay = "2026-05-14";
    const firstRunNow = new Date("2026-05-15T01:00:00.000Z");
    const secondRunNow = new Date("2026-05-15T03:00:00.000Z");

    await OrderModel.create([
      {
        merchantId: merchantKwdId,
        branchId: branchKwd1Id,
        externalOrderId: "ORD-KW-1",
        customerPhone: "+96550000001",
        items: [
          {
            externalItemId: "MATCHA",
            name: { en: "Matcha", ar: "ماتشا" },
            unitPriceMinor: 2250, // 2.250 KWD
            quantity: 2,
            lineTotalMinor: 4500,
          },
        ],
        grossTotalMinor: 4500,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 4500,
        cashbackEarnedMinor: 450,
        currency: "KWD",
        status: "closed",
        completedAt: new Date("2026-05-14T10:00:00.000Z"),
      },
    ]);

    await wiserRollupService.rollupMerchantDay(merchantKwdId, targetDay, firstRunNow);
    await wiserRollupService.rollupMerchantDay(merchantKwdId, targetDay, secondRunNow);

    const docsAfterSecondRun = await DailyAnalyticsModel.find({
      merchantId: merchantKwdId,
      dateUtc: targetDay,
    }).exec();

    // Exactly 2 docs: 1 branch doc + 1 merchant-level (branchId: null) doc; zero duplicates
    expect(docsAfterSecondRun).toHaveLength(2);
    for (const doc of docsAfterSecondRun) {
      expect(doc.computedAt.toISOString()).toBe(secondRunNow.toISOString());
      expect(doc.grossSalesMinor).toBe(4500);
    }

    // Now void the order and re-run rollup -> stale branch doc must be removed, merchant doc zeroed
    await ordersFacade.updateOrderStatus({
      merchantId: merchantKwdId,
      externalOrderId: "ORD-KW-1",
      status: "voided",
    });

    const thirdRunResult = await wiserRollupService.rollupMerchantDay(
      merchantKwdId,
      targetDay,
      new Date("2026-05-15T04:00:00.000Z"),
    );
    expect(thirdRunResult.branchRollupsCount).toBe(0);
    expect(thirdRunResult.staleBranchRollupsDeleted).toBe(1);

    const docsAfterVoid = await DailyAnalyticsModel.find({
      merchantId: merchantKwdId,
      dateUtc: targetDay,
    }).exec();
    expect(docsAfterVoid).toHaveLength(1);
    expect(docsAfterVoid[0]?.branchId).toBeNull();
    expect(docsAfterVoid[0]?.orderCount).toBe(0);
  });

  it("supports multi-day backfill and rolls up only active merchants in runDailyRollupForAllMerchants (AC6)", async () => {
    const now = new Date("2026-05-15T02:00:00.000Z");

    await OrderModel.create([
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-DAY-12",
        customerPhone: "+966500000010",
        items: [
          {
            externalItemId: "TEA",
            name: { en: "Karak Tea", ar: "شاي كرك" },
            unitPriceMinor: 800,
            quantity: 1,
            lineTotalMinor: 800,
          },
        ],
        grossTotalMinor: 800,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 800,
        cashbackEarnedMinor: 80,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-12T09:00:00.000Z"),
      },
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-DAY-13",
        customerPhone: "+966500000010",
        items: [
          {
            externalItemId: "TEA",
            name: { en: "Karak Tea", ar: "شاي كرك" },
            unitPriceMinor: 800,
            quantity: 2,
            lineTotalMinor: 1600,
          },
        ],
        grossTotalMinor: 1600,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 1600,
        cashbackEarnedMinor: 160,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-13T09:00:00.000Z"),
      },
    ]);

    const rangeResult = await wiserRollupService.rollupMerchantDateRange(
      merchantAId,
      "2026-05-12",
      "2026-05-14",
      now,
    );
    expect(rangeResult.daysProcessed).toBe(3);

    const merchantLevelRows = await dailyAnalyticsRepository.findByDateRange({
      merchantId: merchantAId,
      startDateUtc: "2026-05-12",
      endDateUtc: "2026-05-14",
      branchId: null,
    });
    expect(
      merchantLevelRows.map((row) => ({ dateUtc: row.dateUtc, gross: row.grossSalesMinor })),
    ).toEqual([
      { dateUtc: "2026-05-12", gross: 800 },
      { dateUtc: "2026-05-13", gross: 1600 },
      { dateUtc: "2026-05-14", gross: 0 },
    ]);

    // runDailyRollupForAllMerchants processes the 3 active merchants and ignores merchantInactive
    const allSummary = await wiserRollupService.runDailyRollupForAllMerchants(now);
    expect(allSummary).toEqual({
      dateUtc: "2026-05-14",
      totalMerchants: 3,
      succeededCount: 3,
      failedCount: 0,
    });

    const inactiveDocs = await DailyAnalyticsModel.find({
      merchantId: merchantInactiveId,
    }).exec();
    expect(inactiveDocs).toHaveLength(0);
  });

  it("self-heals historical daily_analytics when OutboxRunner processes a late-synced order.created event (AC7)", async () => {
    const yesterdayIso = "2026-05-14T21:00:00.000Z";
    const now = new Date("2026-05-15T06:00:00.000Z");

    await OrderModel.create({
      merchantId: merchantAId,
      branchId: branchA1Id,
      externalOrderId: "ORD-LATE-SYNC",
      customerPhone: "+966500000055",
      items: [
        {
          externalItemId: "CAKE",
          name: { en: "Honey Cake", ar: "كيكة العسل" },
          unitPriceMinor: 3500,
          quantity: 1,
          lineTotalMinor: 3500,
        },
      ],
      grossTotalMinor: 3500,
      discountMinor: 0,
      walletRedeemedMinor: 0,
      netPaidMinor: 3500,
      cashbackEarnedMinor: 350,
      currency: "SAR",
      status: "closed",
      completedAt: new Date(yesterdayIso),
    });

    await OutboxJobModel.create({
      merchantId: merchantAId,
      type: ORDER_CREATED_OUTBOX_TYPE,
      payload: {
        orderId: new Types.ObjectId().toString(),
        externalOrderId: "ORD-LATE-SYNC",
        branchId: branchA1Id.toString(),
        completedAt: yesterdayIso,
      },
      status: "pending",
      attempts: 0,
      maxAttempts: 5,
      nextRunAt: new Date(Date.now() - 1000),
    });

    const runner = new OutboxRunner({ logger: silentLogger });
    runner.registerHandler(ORDER_CREATED_OUTBOX_TYPE, async (job) => {
      await wiserRollupService.handleOrderCreatedForHistoricalSelfHeal({
        merchantId: job.merchantId?.toString() ?? null,
        completedAt:
          typeof job.payload["completedAt"] === "string" ? job.payload["completedAt"] : null,
        now,
      });
    });

    const processed = await runner.processNextJob();
    expect(processed).toBe(true);

    const healedDocs = await dailyAnalyticsRepository.findByDateRange({
      merchantId: merchantAId,
      startDateUtc: "2026-05-14",
      endDateUtc: "2026-05-14",
    });
    expect(healedDocs).toHaveLength(2);
    const merchantRow = healedDocs.find((doc) => doc.branchId === null);
    expect(merchantRow?.grossSalesMinor).toBe(3500);
    expect(merchantRow?.orderCount).toBe(1);
  });

  it("verifies IXSCAN (zero COLLSCAN) via explain('executionStats') on orders, ledger_entries, and daily_analytics Wiser queries (AC9)", async () => {
    const startUtc = new Date("2026-05-14T00:00:00.000Z");
    const endUtc = new Date("2026-05-15T00:00:00.000Z");

    // Seed target Merchant A docs + decoy docs for Merchant B and another date to prove bounded totalDocsExamined
    await OrderModel.create([
      {
        merchantId: merchantAId,
        branchId: branchA1Id,
        externalOrderId: "ORD-EXPLAIN-1",
        customerPhone: "+966500000077",
        items: [
          {
            externalItemId: "EX-1",
            name: { en: "Item 1", ar: "صنف ١" },
            unitPriceMinor: 1000,
            quantity: 1,
            lineTotalMinor: 1000,
          },
        ],
        grossTotalMinor: 1000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 1000,
        cashbackEarnedMinor: 100,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T12:00:00.000Z"),
      },
      {
        merchantId: merchantBId,
        branchId: branchB1Id,
        externalOrderId: "ORD-EXPLAIN-DECOY-B",
        customerPhone: "+966500000099",
        items: [
          {
            externalItemId: "EX-2",
            name: { en: "Item 2", ar: "صنف ٢" },
            unitPriceMinor: 2000,
            quantity: 1,
            lineTotalMinor: 2000,
          },
        ],
        grossTotalMinor: 2000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 2000,
        cashbackEarnedMinor: 100,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-14T12:00:00.000Z"),
      },
      {
        merchantId: merchantAId,
        branchId: branchA2Id,
        externalOrderId: "ORD-EXPLAIN-DECOY-OTHER-DAY",
        customerPhone: "+966500000077",
        items: [
          {
            externalItemId: "EX-1",
            name: { en: "Item 1", ar: "صنف ١" },
            unitPriceMinor: 1000,
            quantity: 1,
            lineTotalMinor: 1000,
          },
        ],
        grossTotalMinor: 1000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 1000,
        cashbackEarnedMinor: 100,
        currency: "SAR",
        status: "closed",
        completedAt: new Date("2026-05-10T12:00:00.000Z"),
      },
    ]);

    await LedgerEntryModel.create([
      {
        merchantId: merchantAId,
        transactionGroupId: "tx-explain-1",
        accountType: "customer_wallet",
        customerPhone: "+966500000077",
        type: "cashback_earn",
        reason: "Explain test",
        referenceId: "ORD-EXPLAIN-1",
        amountMinor: 100,
        balanceAfterMinor: 100,
        currency: "SAR",
        createdAt: new Date("2026-05-14T12:00:00.000Z"),
      },
      {
        merchantId: merchantBId,
        transactionGroupId: "tx-explain-decoy-b",
        accountType: "customer_wallet",
        customerPhone: "+966500000099",
        type: "cashback_earn",
        reason: "Decoy merchant B",
        referenceId: "ORD-EXPLAIN-DECOY-B",
        amountMinor: 100,
        balanceAfterMinor: 100,
        currency: "SAR",
        createdAt: new Date("2026-05-14T12:00:00.000Z"),
      },
    ]);

    await wiserRollupService.rollupMerchantDay(
      merchantAId,
      "2026-05-14",
      new Date("2026-05-15T01:00:00.000Z"),
    );
    await wiserRollupService.rollupMerchantDay(
      merchantBId,
      "2026-05-14",
      new Date("2026-05-15T01:00:00.000Z"),
    );

    // 1. orders merchant-wide Wiser aggregation pipeline
    const ordersMerchantExplain: unknown = await OrderModel.aggregate(
      buildOrdersWiserPipeline({ merchantId: merchantAId, startUtc, endUtc }),
    ).explain("executionStats");
    expect(explainUsesIndexScanWithoutCollscan(ordersMerchantExplain)).toBe(true);
    expect(extractTotalDocsExamined(ordersMerchantExplain)).toBe(1);

    // 2. orders branch-filtered Wiser aggregation pipeline
    const ordersBranchExplain: unknown = await OrderModel.aggregate(
      buildOrdersWiserPipeline({
        merchantId: merchantAId,
        branchId: branchA1Id,
        startUtc,
        endUtc,
      }),
    ).explain("executionStats");
    expect(explainUsesIndexScanWithoutCollscan(ordersBranchExplain)).toBe(true);
    expect(extractTotalDocsExamined(ordersBranchExplain)).toBe(1);

    // 3. ledger_entries Loyalty ROI aggregation pipeline
    const ledgerExplain: unknown = await LedgerEntryModel.aggregate(
      buildLoyaltyLedgerWiserPipeline({ merchantId: merchantAId, startUtc, endUtc }),
    ).explain("executionStats");
    expect(explainUsesIndexScanWithoutCollscan(ledgerExplain)).toBe(true);
    expect(extractTotalDocsExamined(ledgerExplain)).toBe(1);

    // 4. daily_analytics date-range query (merchant-wide and branch-filtered; zero blocking SORT)
    const dailyRangeExplain: unknown = await DailyAnalyticsModel.find({
      merchantId: merchantAId,
      dateUtc: { $gte: "2026-05-01", $lte: "2026-05-31" },
    })
      .sort({ dateUtc: 1 })
      .explain("executionStats");
    expect(explainUsesIndexScanWithoutBlockingSort(dailyRangeExplain)).toBe(true);
    expect(extractTotalDocsExamined(dailyRangeExplain)).toBe(2);

    const dailyBranchExplain: unknown = await DailyAnalyticsModel.find({
      merchantId: merchantAId,
      dateUtc: { $gte: "2026-05-01", $lte: "2026-05-31" },
      branchId: branchA1Id,
    })
      .sort({ dateUtc: 1 })
      .explain("executionStats");
    expect(explainUsesIndexScanWithoutBlockingSort(dailyBranchExplain)).toBe(true);
    expect(extractTotalDocsExamined(dailyBranchExplain)).toBe(1);

    // Also verify public facade methods execute cleanly end-to-end
    const ordersFacadeResult = await ordersFacade.aggregateOrdersForWiser({
      merchantId: merchantAId,
      startUtc,
      endUtc,
      branchId: branchA1Id,
    });
    expect(ordersFacadeResult.merchantTotals.orderCount).toBe(1);

    const ledgerFacadeResult = await walletLedgerFacade.aggregateLoyaltyLedgerForWiser({
      merchantId: merchantAId,
      startUtc,
      endUtc,
    });
    expect(ledgerFacadeResult.cashbackEarnMinor).toBe(100);
    expect(ledgerFacadeResult.cashbackIssuedMinor).toBe(100);
  });
});
