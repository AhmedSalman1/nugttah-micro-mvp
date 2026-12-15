import { Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import type { WiserOrdersAggregationResult } from "../../../src/modules/orders/index.js";
import type { WiserLoyaltyLedgerAggregationResult } from "../../../src/modules/wallet-ledger/index.js";
import type { DailyAnalyticsDocument } from "../../../src/modules/wiser-analytics/daily-analytics.model.js";
import type {
  DailyAnalyticsRepository,
  UpsertDailyAnalyticsInput,
} from "../../../src/modules/wiser-analytics/daily-analytics.repository.js";
import {
  createWiserRollupService,
  formatUtcDate,
  getPreviousUtcDate,
  getUtcDayBounds,
  isCompletedUtcDay,
  parseUtcDate,
} from "../../../src/modules/wiser-analytics/wiser-rollup.service.js";
import { AppError } from "../../../src/platform/errors/app-error.js";
import { createLogger } from "../../../src/platform/logging/logger.js";

describe("Wiser UTC date utilities", () => {
  it("formats and parses valid UTC dates and computes half-open day bounds", () => {
    const sample = new Date("2026-05-14T23:59:59.999Z");
    expect(formatUtcDate(sample)).toBe("2026-05-14");
    expect(getPreviousUtcDate(sample)).toBe("2026-05-13");

    const { startUtc, endUtc } = getUtcDayBounds("2026-05-14");
    expect(startUtc.toISOString()).toBe("2026-05-14T00:00:00.000Z");
    expect(endUtc.toISOString()).toBe("2026-05-15T00:00:00.000Z");
  });

  it("rejects malformed or impossible calendar dates", () => {
    expect(() => parseUtcDate("2026/05/14")).toThrow(AppError);
    expect(() => parseUtcDate("2026-02-30")).toThrow(AppError);
    expect(() => parseUtcDate("2026-13-01")).toThrow(AppError);
  });

  it("distinguishes completed past UTC days from current and future days", () => {
    const now = new Date("2026-05-15T00:05:00.000Z");
    expect(isCompletedUtcDay("2026-05-14", now)).toBe(true);
    expect(isCompletedUtcDay("2026-05-15", now)).toBe(false);
    expect(isCompletedUtcDay("2026-05-16", now)).toBe(false);
  });
});

describe("wiserRollupService unit tests", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });

  function createMockRepo() {
    const upserted: UpsertDailyAnalyticsInput[] = [];
    const upsertDailyRollup = vi.fn((input: UpsertDailyAnalyticsInput) => {
      upserted.push(input);
      return Promise.resolve({} as DailyAnalyticsDocument);
    });
    const findByDateRange = vi.fn(() => Promise.resolve([]));
    const deleteStaleBranchRollups = vi.fn(() => Promise.resolve(0));
    const repo: DailyAnalyticsRepository = {
      upsertDailyRollup,
      findByDateRange,
      deleteStaleBranchRollups,
    };
    return { repo, upserted, upsertDailyRollup, deleteStaleBranchRollups };
  }

  it("rejects rolling up the current in-progress or future UTC day", async () => {
    const { repo, upsertDailyRollup } = createMockRepo();
    const service = createWiserRollupService({
      dailyAnalyticsRepo: repo,
      logger: silentLogger,
    });

    const now = new Date("2026-05-15T12:00:00.000Z");
    const merchantId = new Types.ObjectId().toString();

    await expect(service.rollupMerchantDay(merchantId, "2026-05-15", now)).rejects.toThrow(
      AppError,
    );
    await expect(service.rollupMerchantDay(merchantId, "2026-05-16", now)).rejects.toThrow(
      AppError,
    );
    expect(upsertDailyRollup).not.toHaveBeenCalled();
  });

  it("upserts per-branch docs and merchant-level doc with ledger-exact loyalty figures (KWD minor units)", async () => {
    const { repo, upserted } = createMockRepo();
    const merchantId = new Types.ObjectId().toString();
    const branch1Id = new Types.ObjectId().toString();
    const branch2Id = new Types.ObjectId().toString();

    // KWD uses 3 decimal places (fils: 1 KWD = 1000 minor units)
    const ordersAgg: WiserOrdersAggregationResult = {
      branches: [
        {
          branchId: branch1Id,
          orderCount: 2,
          grossSalesMinor: 12_500,
          netPaidMinor: 11_000,
          cashbackEarnedMinor: 1_100,
          walletRedeemedMinor: 1_500,
          uniqueCustomersCount: 1,
          repeatCustomersCount: 1,
          itemStats: [
            {
              externalItemId: "ITEM-1",
              name: { en: "Arabic Coffee", ar: "قهوة عربية" },
              unitsSold: 3,
              grossRevenueMinor: 12_500,
            },
          ],
        },
        {
          branchId: branch2Id,
          orderCount: 1,
          grossSalesMinor: 4_750,
          netPaidMinor: 4_750,
          cashbackEarnedMinor: 0, // anonymous order
          walletRedeemedMinor: 0,
          uniqueCustomersCount: 0,
          repeatCustomersCount: 0,
          itemStats: [
            {
              externalItemId: "ITEM-1",
              name: { en: "Arabic Coffee", ar: "قهوة عربية" },
              unitsSold: 1,
              grossRevenueMinor: 4_750,
            },
          ],
        },
      ],
      merchantTotals: {
        orderCount: 3,
        grossSalesMinor: 17_250,
        netPaidMinor: 15_750,
        cashbackEarnedMinor: 1_100,
        walletRedeemedMinor: 1_500,
        uniqueCustomersCount: 1,
        repeatCustomersCount: 1,
        itemStats: [
          {
            externalItemId: "ITEM-1",
            name: { en: "Arabic Coffee", ar: "قهوة عربية" },
            unitsSold: 4,
            grossRevenueMinor: 17_250,
          },
        ],
      },
    };

    // Ledger includes a -200 fils reconciliation adjustment so ledger-exact issued is 900
    const ledgerAgg: WiserLoyaltyLedgerAggregationResult = {
      cashbackEarnMinor: 1_100,
      cashbackIssuedMinor: 900,
      cashbackRedeemedMinor: 1_500,
      reconciliationAdjustmentMinor: -200,
    };

    const service = createWiserRollupService({
      dailyAnalyticsRepo: repo,
      ordersFacade: {
        aggregateOrdersForWiser: vi.fn(() => Promise.resolve(ordersAgg)),
      },
      walletLedgerFacade: {
        aggregateLoyaltyLedgerForWiser: vi.fn(() => Promise.resolve(ledgerAgg)),
      },
      logger: silentLogger,
    });

    const now = new Date("2026-05-15T01:00:00.000Z");
    const result = await service.rollupMerchantDay(merchantId, "2026-05-14", now);

    expect(result).toEqual({
      merchantId,
      dateUtc: "2026-05-14",
      branchRollupsCount: 2,
      staleBranchRollupsDeleted: 0,
      merchantOrderCount: 3,
      computedAt: now,
    });

    expect(upserted).toHaveLength(3);

    // Branch 1 uses branch-attributed cashback from closed orders
    expect(upserted[0]).toMatchObject({
      merchantId,
      branchId: branch1Id,
      dateUtc: "2026-05-14",
      orderCount: 2,
      grossSalesMinor: 12_500,
      cashbackIssuedMinor: 1_100,
      cashbackRedeemedMinor: 1_500,
      uniqueCustomersCount: 1,
      repeatCustomersCount: 1,
    });

    // Branch 2 anonymous order has 0 unique/repeat customers
    expect(upserted[1]).toMatchObject({
      merchantId,
      branchId: branch2Id,
      dateUtc: "2026-05-14",
      orderCount: 1,
      grossSalesMinor: 4_750,
      uniqueCustomersCount: 0,
      repeatCustomersCount: 0,
    });

    // Merchant-level doc (branchId: null) uses ledger-exact cashback figures
    expect(upserted[2]).toMatchObject({
      merchantId,
      branchId: null,
      dateUtc: "2026-05-14",
      orderCount: 3,
      grossSalesMinor: 17_250,
      netPaidMinor: 15_750,
      cashbackIssuedMinor: 900,
      cashbackRedeemedMinor: 1_500,
      uniqueCustomersCount: 1,
      repeatCustomersCount: 1,
    });
  });

  it("handles an empty day cleanly by upserting a zeroed merchant-level doc and cleaning stale branches", async () => {
    const { repo, upserted, deleteStaleBranchRollups } = createMockRepo();
    const merchantId = new Types.ObjectId().toString();

    const service = createWiserRollupService({
      dailyAnalyticsRepo: repo,
      ordersFacade: {
        aggregateOrdersForWiser: vi.fn(() =>
          Promise.resolve({
            branches: [],
            merchantTotals: {
              orderCount: 0,
              grossSalesMinor: 0,
              netPaidMinor: 0,
              cashbackEarnedMinor: 0,
              walletRedeemedMinor: 0,
              uniqueCustomersCount: 0,
              repeatCustomersCount: 0,
              itemStats: [],
            },
          }),
        ),
      },
      walletLedgerFacade: {
        aggregateLoyaltyLedgerForWiser: vi.fn(() =>
          Promise.resolve({
            cashbackEarnMinor: 0,
            cashbackIssuedMinor: 0,
            cashbackRedeemedMinor: 0,
            reconciliationAdjustmentMinor: 0,
          }),
        ),
      },
      logger: silentLogger,
    });

    const now = new Date("2026-05-15T01:00:00.000Z");
    const result = await service.rollupMerchantDay(merchantId, "2026-05-14", now);

    expect(result.branchRollupsCount).toBe(0);
    expect(result.merchantOrderCount).toBe(0);
    expect(deleteStaleBranchRollups).toHaveBeenCalledWith(merchantId, "2026-05-14", []);
    expect(upserted).toHaveLength(1);
    expect(upserted[0]).toMatchObject({
      merchantId,
      branchId: null,
      dateUtc: "2026-05-14",
      orderCount: 0,
      grossSalesMinor: 0,
      itemStats: [],
    });
  });

  it("isolates per-merchant failures in runDailyRollupForAllMerchants", async () => {
    const { repo } = createMockRepo();
    const m1 = new Types.ObjectId();
    const m2 = new Types.ObjectId();
    const m3 = new Types.ObjectId();

    const aggregateOrdersForWiser = vi.fn((input: { merchantId: Types.ObjectId | string }) => {
      if (input.merchantId.toString() === m2.toString()) {
        return Promise.reject(new Error("Simulated merchant 2 failure"));
      }
      return Promise.resolve({
        branches: [],
        merchantTotals: {
          orderCount: 0,
          grossSalesMinor: 0,
          netPaidMinor: 0,
          cashbackEarnedMinor: 0,
          walletRedeemedMinor: 0,
          uniqueCustomersCount: 0,
          repeatCustomersCount: 0,
          itemStats: [],
        },
      });
    });

    const service = createWiserRollupService({
      dailyAnalyticsRepo: repo,
      ordersFacade: { aggregateOrdersForWiser },
      walletLedgerFacade: {
        aggregateLoyaltyLedgerForWiser: vi.fn(() =>
          Promise.resolve({
            cashbackEarnMinor: 0,
            cashbackIssuedMinor: 0,
            cashbackRedeemedMinor: 0,
            reconciliationAdjustmentMinor: 0,
          }),
        ),
      },
      tenantRepo: {
        findActiveMerchantIds: vi.fn(() => Promise.resolve([m1, m2, m3])),
      },
      logger: silentLogger,
    });

    const now = new Date("2026-05-15T02:00:00.000Z");
    const summary = await service.runDailyRollupForAllMerchants(now);

    expect(summary).toEqual({
      dateUtc: "2026-05-14",
      totalMerchants: 3,
      succeededCount: 2,
      failedCount: 1,
    });
  });

  it("self-heals only completed past UTC days on order.created events", async () => {
    const { repo } = createMockRepo();
    const merchantId = new Types.ObjectId().toString();
    const aggregateOrdersForWiser = vi.fn(() =>
      Promise.resolve({
        branches: [],
        merchantTotals: {
          orderCount: 0,
          grossSalesMinor: 0,
          netPaidMinor: 0,
          cashbackEarnedMinor: 0,
          walletRedeemedMinor: 0,
          uniqueCustomersCount: 0,
          repeatCustomersCount: 0,
          itemStats: [],
        },
      }),
    );

    const service = createWiserRollupService({
      dailyAnalyticsRepo: repo,
      ordersFacade: { aggregateOrdersForWiser },
      walletLedgerFacade: {
        aggregateLoyaltyLedgerForWiser: vi.fn(() =>
          Promise.resolve({
            cashbackEarnMinor: 0,
            cashbackIssuedMinor: 0,
            cashbackRedeemedMinor: 0,
            reconciliationAdjustmentMinor: 0,
          }),
        ),
      },
      logger: silentLogger,
    });

    const now = new Date("2026-05-15T10:00:00.000Z");

    // Current UTC day -> must NOT trigger rollup
    const currentDayResult = await service.handleOrderCreatedForHistoricalSelfHeal({
      merchantId,
      completedAt: "2026-05-15T09:30:00.000Z",
      now,
    });
    expect(currentDayResult.triggered).toBe(false);
    expect(currentDayResult.dateUtc).toBe("2026-05-15");
    expect(aggregateOrdersForWiser).not.toHaveBeenCalled();

    // Past completed UTC day -> triggers idempotent rollup
    const pastDayResult = await service.handleOrderCreatedForHistoricalSelfHeal({
      merchantId,
      completedAt: "2026-05-13T22:15:00.000Z",
      now,
    });
    expect(pastDayResult.triggered).toBe(true);
    expect(pastDayResult.dateUtc).toBe("2026-05-13");
    expect(pastDayResult.rollupResult?.dateUtc).toBe("2026-05-13");
    expect(aggregateOrdersForWiser).toHaveBeenCalledTimes(1);
  });

  it("clamps negative net cashbackIssuedMinor to 0 at the daily_analytics persistence boundary", async () => {
    const { repo, upserted } = createMockRepo();
    const merchantId = new Types.ObjectId().toString();

    const service = createWiserRollupService({
      dailyAnalyticsRepo: repo,
      ordersFacade: {
        aggregateOrdersForWiser: vi.fn(() =>
          Promise.resolve({
            branches: [],
            merchantTotals: {
              orderCount: 0,
              grossSalesMinor: 0,
              netPaidMinor: 0,
              cashbackEarnedMinor: 0,
              walletRedeemedMinor: 0,
              uniqueCustomersCount: 0,
              repeatCustomersCount: 0,
              itemStats: [],
            },
          }),
        ),
      },
      walletLedgerFacade: {
        aggregateLoyaltyLedgerForWiser: vi.fn(() =>
          Promise.resolve({
            cashbackEarnMinor: 100,
            cashbackIssuedMinor: -300,
            cashbackRedeemedMinor: 0,
            reconciliationAdjustmentMinor: -400,
          }),
        ),
      },
      logger: silentLogger,
    });

    await service.rollupMerchantDay(merchantId, "2026-05-14", new Date("2026-05-15T01:00:00.000Z"));
    expect(upserted).toHaveLength(1);
    expect(upserted[0]?.cashbackIssuedMinor).toBe(0);
  });

  it("validates startDateUtc <= endDateUtc and completed endDateUtc in rollupMerchantDateRange", async () => {
    const { repo } = createMockRepo();
    const merchantId = new Types.ObjectId().toString();
    const service = createWiserRollupService({
      dailyAnalyticsRepo: repo,
      logger: silentLogger,
    });

    const now = new Date("2026-05-15T02:00:00.000Z");

    await expect(
      service.rollupMerchantDateRange(merchantId, "2026-05-14", "2026-05-12", now),
    ).rejects.toThrow(AppError);

    await expect(
      service.rollupMerchantDateRange(merchantId, "2026-05-13", "2026-05-15", now),
    ).rejects.toThrow(AppError);
  });
});
