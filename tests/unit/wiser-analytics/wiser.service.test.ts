import { Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import type { WiserOrdersAggregationResult } from "../../../src/modules/orders/index.js";
import type { WiserLoyaltyLedgerAggregationResult } from "../../../src/modules/wallet-ledger/index.js";
import type { DailyAnalyticsDocument } from "../../../src/modules/wiser-analytics/daily-analytics.model.js";
import { createWiserService } from "../../../src/modules/wiser-analytics/wiser.service.js";
import {
  wiserBaseQuerySchema,
  wiserMenuEngineeringQuerySchema,
} from "../../../src/modules/wiser-analytics/wiser.schema.js";
import type { AppError } from "../../../src/platform/errors/app-error.js";
import { fromMinorUnits } from "../../../src/platform/money/minor-units.js";
import type { BranchDocument } from "../../../src/platform/tenant/branch.model.js";

const FIXED_NOW = new Date("2026-12-15T14:30:00.000Z"); // todayUtc = 2026-12-15, yesterdayUtc = 2026-12-14
const MERCHANT_ID = new Types.ObjectId().toString();
const BRANCH_1_ID = new Types.ObjectId().toString();

function makeRollupDoc(
  overrides: Partial<{
    dateUtc: string;
    branchId: Types.ObjectId | null;
    orderCount: number;
    grossSalesMinor: number;
    netPaidMinor: number;
    uniqueCustomersCount: number;
    repeatCustomersCount: number;
    cashbackIssuedMinor: number;
    cashbackRedeemedMinor: number;
    itemStats: DailyAnalyticsDocument["itemStats"];
  }> = {},
): DailyAnalyticsDocument {
  return {
    _id: new Types.ObjectId(),
    merchantId: new Types.ObjectId(MERCHANT_ID),
    branchId: overrides.branchId ?? null,
    dateUtc: overrides.dateUtc ?? "2026-12-13",
    orderCount: overrides.orderCount ?? 0,
    grossSalesMinor: overrides.grossSalesMinor ?? 0,
    netPaidMinor: overrides.netPaidMinor ?? 0,
    uniqueCustomersCount: overrides.uniqueCustomersCount ?? 0,
    repeatCustomersCount: overrides.repeatCustomersCount ?? 0,
    cashbackIssuedMinor: overrides.cashbackIssuedMinor ?? 0,
    cashbackRedeemedMinor: overrides.cashbackRedeemedMinor ?? 0,
    itemStats: overrides.itemStats ?? [],
    computedAt: FIXED_NOW,
  } as unknown as DailyAnalyticsDocument;
}

function makeLiveOrdersAgg(
  overrides: Partial<WiserOrdersAggregationResult["merchantTotals"]> = {},
): WiserOrdersAggregationResult {
  return {
    branches: [],
    merchantTotals: {
      orderCount: overrides.orderCount ?? 0,
      grossSalesMinor: overrides.grossSalesMinor ?? 0,
      netPaidMinor: overrides.netPaidMinor ?? 0,
      cashbackEarnedMinor: overrides.cashbackEarnedMinor ?? 0,
      walletRedeemedMinor: overrides.walletRedeemedMinor ?? 0,
      uniqueCustomersCount: overrides.uniqueCustomersCount ?? 0,
      repeatCustomersCount: overrides.repeatCustomersCount ?? 0,
      itemStats: overrides.itemStats ?? [],
    },
  };
}

function makeLiveLedgerAgg(
  overrides: Partial<WiserLoyaltyLedgerAggregationResult> = {},
): WiserLoyaltyLedgerAggregationResult {
  return {
    cashbackEarnMinor: overrides.cashbackEarnMinor ?? 0,
    cashbackIssuedMinor: overrides.cashbackIssuedMinor ?? 0,
    cashbackRedeemedMinor: overrides.cashbackRedeemedMinor ?? 0,
    reconciliationAdjustmentMinor: overrides.reconciliationAdjustmentMinor ?? 0,
  };
}

function makeBranchDoc(id: string): BranchDocument {
  return {
    _id: new Types.ObjectId(id),
    merchantId: new Types.ObjectId(MERCHANT_ID),
    externalBranchId: "BR-01",
    name: { en: "Main Branch", ar: "الفرع الرئيسي" },
    isActive: true,
  } as unknown as BranchDocument;
}

describe("T007 Unit: wiser.schema", () => {
  it("accepts valid base and menu engineering query params and applies default limit", () => {
    const base = wiserBaseQuerySchema.parse({
      startDate: "2026-12-01",
      endDate: "2026-12-15",
      branchId: BRANCH_1_ID,
    });
    expect(base).toEqual({
      startDate: "2026-12-01",
      endDate: "2026-12-15",
      branchId: BRANCH_1_ID,
    });

    const menuDefault = wiserMenuEngineeringQuerySchema.parse({
      startDate: "2026-12-01",
      endDate: "2026-12-15",
    });
    expect(menuDefault.limit).toBe(10);

    const menuCustom = wiserMenuEngineeringQuerySchema.parse({
      startDate: "2026-12-01",
      endDate: "2026-12-15",
      limit: "25",
    });
    expect(menuCustom.limit).toBe(25);
  });

  it("rejects impossible calendar dates, reversed ranges, spans > 366 days, invalid ObjectId, and out-of-range limit", () => {
    expect(() =>
      wiserBaseQuerySchema.parse({ startDate: "2026-02-30", endDate: "2026-03-01" }),
    ).toThrow();
    expect(() =>
      wiserBaseQuerySchema.parse({ startDate: "2026-12-15", endDate: "2026-12-14" }),
    ).toThrow();
    expect(() =>
      wiserBaseQuerySchema.parse({ startDate: "2025-01-01", endDate: "2026-01-02" }),
    ).toThrow();
    expect(() =>
      wiserBaseQuerySchema.parse({
        startDate: "2026-12-01",
        endDate: "2026-12-15",
        branchId: "not-an-object-id",
      }),
    ).toThrow();
    expect(() =>
      wiserMenuEngineeringQuerySchema.parse({
        startDate: "2026-12-01",
        endDate: "2026-12-15",
        limit: "0",
      }),
    ).toThrow();
    expect(() =>
      wiserMenuEngineeringQuerySchema.parse({
        startDate: "2026-12-01",
        endDate: "2026-12-15",
        limit: "51",
      }),
    ).toThrow();
    expect(() =>
      wiserMenuEngineeringQuerySchema.parse({
        startDate: "2026-12-01",
        endDate: "2026-12-15",
        limit: "1e1",
      }),
    ).toThrow();
    expect(() =>
      wiserMenuEngineeringQuerySchema.parse({
        startDate: "2026-12-01",
        endDate: "2026-12-15",
        limit: "0x10",
      }),
    ).toThrow();
    expect(() =>
      wiserMenuEngineeringQuerySchema.parse({
        startDate: "2026-12-01",
        endDate: "2026-12-15",
        limit: true,
      }),
    ).toThrow();
  });
});

describe("T007 Unit: wiser.service", () => {
  it("reads strictly from daily_analytics for historical-only ranges without scanning orders or ledger_entries", async () => {
    const findByDateRange = vi.fn().mockResolvedValue([
      makeRollupDoc({
        dateUtc: "2026-12-13",
        orderCount: 10,
        grossSalesMinor: 100_000,
        netPaidMinor: 95_000,
        uniqueCustomersCount: 8,
        repeatCustomersCount: 2,
        cashbackIssuedMinor: 4_750,
        cashbackRedeemedMinor: 2_000,
      }),
      makeRollupDoc({
        dateUtc: "2026-12-14",
        orderCount: 15,
        grossSalesMinor: 200_000,
        netPaidMinor: 190_000,
        uniqueCustomersCount: 12,
        repeatCustomersCount: 5,
        cashbackIssuedMinor: 9_500,
        cashbackRedeemedMinor: 5_000,
      }),
    ]);
    const aggregateOrdersForWiser = vi.fn();
    const aggregateLoyaltyLedgerForWiser = vi.fn();
    const findActiveBranchById = vi.fn();

    const service = createWiserService({
      dailyAnalyticsRepo: { findByDateRange },
      ordersFacade: { aggregateOrdersForWiser },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser },
      tenantRepo: { findActiveBranchById },
      now: () => FIXED_NOW,
    });

    const health = await service.getBusinessHealthSummary({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-13",
      endDate: "2026-12-14",
    });

    expect(health).toEqual({
      period: { startDate: "2026-12-13", endDate: "2026-12-14" },
      branchId: null,
      orderCount: 25,
      grossSalesMinor: 300_000,
      netPaidMinor: 285_000,
      averageOrderValueMinor: 12_000,
      uniqueCustomersCount: 20,
      repeatCustomersCount: 7,
      repeatCustomerRatePct: 35,
      dataSources: { historicalDaysCount: 2, includesLiveTodayUtc: false },
    });

    const loyalty = await service.getLoyaltyRoi({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-13",
      endDate: "2026-12-14",
    });

    expect(loyalty).toEqual({
      period: { startDate: "2026-12-13", endDate: "2026-12-14" },
      branchId: null,
      grossSalesMinor: 300_000,
      cashbackIssuedMinor: 14_250,
      cashbackRedeemedMinor: 7_000,
      redemptionRatePct: 49.12,
      loyaltyCostPct: 4.75,
      dataSources: { historicalDaysCount: 2, includesLiveTodayUtc: false },
    });

    expect(findByDateRange).toHaveBeenCalledTimes(2);
    expect(aggregateOrdersForWiser).not.toHaveBeenCalled();
    expect(aggregateLoyaltyLedgerForWiser).not.toHaveBeenCalled();
  });

  it("reads strictly from live facades for today-UTC-only ranges without querying daily_analytics", async () => {
    const findByDateRange = vi.fn();
    const aggregateOrdersForWiser = vi.fn().mockResolvedValue(
      makeLiveOrdersAgg({
        orderCount: 4,
        grossSalesMinor: 50_000,
        netPaidMinor: 46_000,
        cashbackEarnedMinor: 2_300,
        walletRedeemedMinor: 4_000,
        uniqueCustomersCount: 3,
        repeatCustomersCount: 1,
      }),
    );
    const aggregateLoyaltyLedgerForWiser = vi.fn().mockResolvedValue(
      makeLiveLedgerAgg({
        cashbackEarnMinor: 2_300,
        cashbackIssuedMinor: 2_500,
        cashbackRedeemedMinor: 4_000,
        reconciliationAdjustmentMinor: 200,
      }),
    );

    const service = createWiserService({
      dailyAnalyticsRepo: { findByDateRange },
      ordersFacade: { aggregateOrdersForWiser },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser },
      tenantRepo: { findActiveBranchById: vi.fn() },
      now: () => FIXED_NOW,
    });

    const health = await service.getBusinessHealthSummary({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-15",
      endDate: "2026-12-15",
    });

    expect(health.orderCount).toBe(4);
    expect(health.averageOrderValueMinor).toBe(12_500);
    expect(health.repeatCustomerRatePct).toBe(33.33);
    expect(health.dataSources).toEqual({ historicalDaysCount: 0, includesLiveTodayUtc: true });

    const loyalty = await service.getLoyaltyRoi({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-15",
      endDate: "2026-12-15",
    });

    expect(loyalty.cashbackIssuedMinor).toBe(2_500);
    expect(loyalty.cashbackRedeemedMinor).toBe(4_000);
    expect(loyalty.redemptionRatePct).toBe(160);
    expect(loyalty.loyaltyCostPct).toBe(5);
    expect(findByDateRange).not.toHaveBeenCalled();
    expect(aggregateOrdersForWiser).toHaveBeenCalledTimes(2);
    expect(aggregateLoyaltyLedgerForWiser).toHaveBeenCalledTimes(1);
  });

  it("merges historical rollups and live today-UTC aggregations accurately for hybrid ranges", async () => {
    const findByDateRange = vi.fn().mockResolvedValue([
      makeRollupDoc({
        dateUtc: "2026-12-14",
        orderCount: 100,
        grossSalesMinor: 1_200_000,
        netPaidMinor: 1_140_000,
        uniqueCustomersCount: 70,
        repeatCustomersCount: 25,
        cashbackIssuedMinor: 57_000,
        cashbackRedeemedMinor: 30_000,
      }),
    ]);
    const aggregateOrdersForWiser = vi.fn().mockResolvedValue(
      makeLiveOrdersAgg({
        orderCount: 20,
        grossSalesMinor: 300_000,
        netPaidMinor: 280_000,
        uniqueCustomersCount: 15,
        repeatCustomersCount: 5,
      }),
    );
    const aggregateLoyaltyLedgerForWiser = vi.fn().mockResolvedValue(
      makeLiveLedgerAgg({
        cashbackIssuedMinor: 14_000,
        cashbackRedeemedMinor: 5_500,
      }),
    );

    const service = createWiserService({
      dailyAnalyticsRepo: { findByDateRange },
      ordersFacade: { aggregateOrdersForWiser },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser },
      tenantRepo: { findActiveBranchById: vi.fn() },
      now: () => FIXED_NOW,
    });

    const health = await service.getBusinessHealthSummary({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-01",
      endDate: "2026-12-15",
    });

    expect(health).toEqual({
      period: { startDate: "2026-12-01", endDate: "2026-12-15" },
      branchId: null,
      orderCount: 120,
      grossSalesMinor: 1_500_000,
      netPaidMinor: 1_420_000,
      averageOrderValueMinor: 12_500,
      uniqueCustomersCount: 85,
      repeatCustomersCount: 30,
      repeatCustomerRatePct: 35.29,
      dataSources: { historicalDaysCount: 14, includesLiveTodayUtc: true },
    });

    const loyalty = await service.getLoyaltyRoi({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-01",
      endDate: "2026-12-15",
    });

    expect(loyalty).toEqual({
      period: { startDate: "2026-12-01", endDate: "2026-12-15" },
      branchId: null,
      grossSalesMinor: 1_500_000,
      cashbackIssuedMinor: 71_000,
      cashbackRedeemedMinor: 35_500,
      redemptionRatePct: 50,
      loyaltyCostPct: 4.73,
      dataSources: { historicalDaysCount: 14, includesLiveTodayUtc: true },
    });
  });

  it("returns zeroed metrics for future-only date ranges without querying any data source", async () => {
    const findByDateRange = vi.fn();
    const aggregateOrdersForWiser = vi.fn();
    const aggregateLoyaltyLedgerForWiser = vi.fn();

    const service = createWiserService({
      dailyAnalyticsRepo: { findByDateRange },
      ordersFacade: { aggregateOrdersForWiser },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser },
      tenantRepo: { findActiveBranchById: vi.fn() },
      now: () => FIXED_NOW,
    });

    const health = await service.getBusinessHealthSummary({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-16",
      endDate: "2026-12-20",
    });
    expect(health.orderCount).toBe(0);
    expect(health.averageOrderValueMinor).toBe(0);
    expect(health.repeatCustomerRatePct).toBe(0);
    expect(health.dataSources).toEqual({ historicalDaysCount: 0, includesLiveTodayUtc: false });

    const menu = await service.getMenuEngineering({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-16",
      endDate: "2026-12-20",
      limit: 10,
    });
    expect(menu.totalDistinctItems).toBe(0);
    expect(menu.topByRevenue).toEqual([]);

    const loyalty = await service.getLoyaltyRoi({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-16",
      endDate: "2026-12-20",
    });
    expect(loyalty.grossSalesMinor).toBe(0);
    expect(loyalty.redemptionRatePct).toBe(0);
    expect(loyalty.loyaltyCostPct).toBe(0);

    expect(findByDateRange).not.toHaveBeenCalled();
    expect(aggregateOrdersForWiser).not.toHaveBeenCalled();
    expect(aggregateLoyaltyLedgerForWiser).not.toHaveBeenCalled();
  });

  it("guards against zero denominators across Business Health and Loyalty ROI", async () => {
    const service = createWiserService({
      dailyAnalyticsRepo: { findByDateRange: vi.fn().mockResolvedValue([]) },
      ordersFacade: { aggregateOrdersForWiser: vi.fn().mockResolvedValue(makeLiveOrdersAgg()) },
      walletLedgerFacade: {
        aggregateLoyaltyLedgerForWiser: vi.fn().mockResolvedValue(makeLiveLedgerAgg()),
      },
      tenantRepo: { findActiveBranchById: vi.fn() },
      now: () => FIXED_NOW,
    });

    const health = await service.getBusinessHealthSummary({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-14",
      endDate: "2026-12-15",
    });
    expect(health.averageOrderValueMinor).toBe(0);
    expect(health.repeatCustomerRatePct).toBe(0);

    const loyalty = await service.getLoyaltyRoi({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-14",
      endDate: "2026-12-15",
    });
    expect(loyalty.redemptionRatePct).toBe(0);
    expect(loyalty.loyaltyCostPct).toBe(0);
  });

  it("preserves exact minor-unit precision across SAR (2 dec), KWD (3 dec), and AED (2 dec)", async () => {
    const service = createWiserService({
      dailyAnalyticsRepo: {
        findByDateRange: vi.fn().mockResolvedValue([
          makeRollupDoc({
            dateUtc: "2026-12-14",
            orderCount: 3,
            grossSalesMinor: 10_001, // KWD 10.001, SAR/AED 100.01
            netPaidMinor: 9_500,
          }),
        ]),
      },
      ordersFacade: { aggregateOrdersForWiser: vi.fn() },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser: vi.fn() },
      tenantRepo: { findActiveBranchById: vi.fn() },
      now: () => FIXED_NOW,
    });

    const health = await service.getBusinessHealthSummary({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-14",
      endDate: "2026-12-14",
    });

    // 10001 / 3 = 3333.666... -> 3334 minor units
    expect(health.averageOrderValueMinor).toBe(3334);
    expect(fromMinorUnits(health.grossSalesMinor, "SAR")).toBe(100.01);
    expect(fromMinorUnits(health.averageOrderValueMinor, "SAR")).toBe(33.34);
    expect(fromMinorUnits(health.grossSalesMinor, "KWD")).toBe(10.001);
    expect(fromMinorUnits(health.averageOrderValueMinor, "KWD")).toBe(3.334);
    expect(fromMinorUnits(health.grossSalesMinor, "AED")).toBe(100.01);
    expect(fromMinorUnits(health.averageOrderValueMinor, "AED")).toBe(33.34);
  });

  it("merges Menu Engineering itemStats across multiple days + live today with deterministic tie-breaking and limit capping", async () => {
    const findByDateRange = vi.fn().mockResolvedValue([
      makeRollupDoc({
        dateUtc: "2026-12-13",
        itemStats: [
          {
            externalItemId: "ITEM-B",
            name: { en: "Item B", ar: "صنف ب" },
            unitsSold: 10,
            grossRevenueMinor: 10_000,
          },
          {
            externalItemId: "ITEM-A",
            name: { en: "Item A", ar: "صنف أ" },
            unitsSold: 10,
            grossRevenueMinor: 10_000,
          },
        ],
      }),
      makeRollupDoc({
        dateUtc: "2026-12-14",
        itemStats: [
          {
            externalItemId: "ITEM-C",
            name: { en: "Item C", ar: "صنف ج" },
            unitsSold: 50,
            grossRevenueMinor: 5_000,
          },
        ],
      }),
    ]);

    const aggregateOrdersForWiser = vi.fn().mockResolvedValue(
      makeLiveOrdersAgg({
        itemStats: [
          {
            externalItemId: "ITEM-D",
            name: { en: "Item D", ar: "صنف د" },
            unitsSold: 2,
            grossRevenueMinor: 20_000,
          },
          {
            externalItemId: "ITEM-A",
            name: { en: "Item A Updated", ar: "صنف أ محدث" },
            unitsSold: 5,
            grossRevenueMinor: 5_000,
          },
        ],
      }),
    );

    const service = createWiserService({
      dailyAnalyticsRepo: { findByDateRange },
      ordersFacade: { aggregateOrdersForWiser },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser: vi.fn() },
      tenantRepo: { findActiveBranchById: vi.fn() },
      now: () => FIXED_NOW,
    });

    const report = await service.getMenuEngineering({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-13",
      endDate: "2026-12-15",
      limit: 2,
    });

    // Totals:
    // ITEM-D: units 2, rev 20_000
    // ITEM-A: units 15, rev 15_000 (updated name)
    // ITEM-B: units 10, rev 10_000
    // ITEM-C: units 50, rev 5_000
    expect(report.totalDistinctItems).toBe(4);
    expect(report.limit).toBe(2);
    expect(report.topByRevenue.map((i) => i.externalItemId)).toEqual(["ITEM-D", "ITEM-A"]);
    expect(report.topByRevenue[1]?.name).toEqual({ en: "Item A Updated", ar: "صنف أ محدث" });
    expect(report.bottomByRevenue.map((i) => i.externalItemId)).toEqual(["ITEM-C", "ITEM-B"]);
    expect(report.topByUnitsSold.map((i) => i.externalItemId)).toEqual(["ITEM-C", "ITEM-A"]);
    expect(report.bottomByUnitsSold.map((i) => i.externalItemId)).toEqual(["ITEM-D", "ITEM-B"]);

    // Tie-break verification: equal revenue and equal units -> externalItemId ASC
    const tieService = createWiserService({
      dailyAnalyticsRepo: {
        findByDateRange: vi.fn().mockResolvedValue([
          makeRollupDoc({
            dateUtc: "2026-12-14",
            itemStats: [
              {
                externalItemId: "ITEM-Z",
                name: { en: "Z", ar: "ز" },
                unitsSold: 10,
                grossRevenueMinor: 10_000,
              },
              {
                externalItemId: "ITEM-A",
                name: { en: "A", ar: "أ" },
                unitsSold: 10,
                grossRevenueMinor: 10_000,
              },
            ],
          }),
        ]),
      },
      ordersFacade: { aggregateOrdersForWiser: vi.fn() },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser: vi.fn() },
      tenantRepo: { findActiveBranchById: vi.fn() },
      now: () => FIXED_NOW,
    });

    const tieReport = await tieService.getMenuEngineering({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-14",
      endDate: "2026-12-14",
      limit: 10,
    });
    expect(tieReport.topByRevenue.map((i) => i.externalItemId)).toEqual(["ITEM-A", "ITEM-Z"]);
    expect(tieReport.bottomByRevenue.map((i) => i.externalItemId)).toEqual(["ITEM-A", "ITEM-Z"]);
    expect(tieReport.topByUnitsSold.map((i) => i.externalItemId)).toEqual(["ITEM-A", "ITEM-Z"]);
    expect(tieReport.bottomByUnitsSold.map((i) => i.externalItemId)).toEqual(["ITEM-A", "ITEM-Z"]);
  });

  it("throws 404 when branchId is missing/inactive/foreign and uses branch order totals for branch-filtered Loyalty ROI", async () => {
    const findActiveBranchById = vi.fn().mockResolvedValue(null);
    const service = createWiserService({
      dailyAnalyticsRepo: { findByDateRange: vi.fn() },
      ordersFacade: { aggregateOrdersForWiser: vi.fn() },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser: vi.fn() },
      tenantRepo: { findActiveBranchById },
      now: () => FIXED_NOW,
    });

    await expect(
      service.getBusinessHealthSummary({
        merchantId: MERCHANT_ID,
        startDate: "2026-12-15",
        endDate: "2026-12-14",
        branchId: BRANCH_1_ID,
      }),
    ).rejects.toMatchObject({ statusCode: 400 } satisfies Partial<AppError>);
    expect(findActiveBranchById).not.toHaveBeenCalled();

    await expect(
      service.getBusinessHealthSummary({
        merchantId: MERCHANT_ID,
        startDate: "2026-12-14",
        endDate: "2026-12-15",
        branchId: "not-a-valid-object-id",
      }),
    ).rejects.toMatchObject({ statusCode: 400 } satisfies Partial<AppError>);
    expect(findActiveBranchById).not.toHaveBeenCalled();

    await expect(
      service.getBusinessHealthSummary({
        merchantId: MERCHANT_ID,
        startDate: "2026-12-14",
        endDate: "2026-12-15",
        branchId: BRANCH_1_ID,
      }),
    ).rejects.toMatchObject({ statusCode: 404 } satisfies Partial<AppError>);

    // Valid branch-filtered Loyalty ROI: must NOT call walletLedgerFacade
    const walletLedgerMock = vi.fn();
    const branchService = createWiserService({
      dailyAnalyticsRepo: {
        findByDateRange: vi.fn().mockResolvedValue([
          makeRollupDoc({
            dateUtc: "2026-12-14",
            branchId: new Types.ObjectId(BRANCH_1_ID),
            grossSalesMinor: 40_000,
            cashbackIssuedMinor: 2_000,
            cashbackRedeemedMinor: 1_000,
          }),
        ]),
      },
      ordersFacade: {
        aggregateOrdersForWiser: vi.fn().mockResolvedValue(
          makeLiveOrdersAgg({
            grossSalesMinor: 60_000,
            cashbackEarnedMinor: 3_000,
            walletRedeemedMinor: 1_500,
          }),
        ),
      },
      walletLedgerFacade: { aggregateLoyaltyLedgerForWiser: walletLedgerMock },
      tenantRepo: { findActiveBranchById: vi.fn().mockResolvedValue(makeBranchDoc(BRANCH_1_ID)) },
      now: () => FIXED_NOW,
    });

    const branchRoi = await branchService.getLoyaltyRoi({
      merchantId: MERCHANT_ID,
      startDate: "2026-12-14",
      endDate: "2026-12-15",
      branchId: BRANCH_1_ID,
    });

    expect(branchRoi).toEqual({
      period: { startDate: "2026-12-14", endDate: "2026-12-15" },
      branchId: BRANCH_1_ID,
      grossSalesMinor: 100_000,
      cashbackIssuedMinor: 5_000,
      cashbackRedeemedMinor: 2_500,
      redemptionRatePct: 50,
      loyaltyCostPct: 5,
      dataSources: { historicalDaysCount: 1, includesLiveTodayUtc: true },
    });
    expect(walletLedgerMock).not.toHaveBeenCalled();
  });
});
