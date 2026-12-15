import { AppError } from "../../platform/errors/app-error.js";
import { tenantRepository as defaultTenantRepository } from "../../platform/tenant/tenant.repository.js";
import {
  ordersFacade as defaultOrdersFacade,
  type AggregateOrdersForWiserInput,
  type WiserOrdersAggregationResult,
} from "../orders/index.js";
import {
  walletLedgerFacade as defaultWalletLedgerFacade,
  type AggregateLoyaltyLedgerForWiserInput,
  type WiserLoyaltyLedgerAggregationResult,
} from "../wallet-ledger/index.js";
import {
  MS_PER_UTC_DAY,
  type DailyAnalyticsDocument,
  type DailyItemStat,
} from "./daily-analytics.model.js";
import {
  dailyAnalyticsRepository as defaultDailyAnalyticsRepository,
  type DailyAnalyticsRepository,
} from "./daily-analytics.repository.js";
import {
  formatUtcDate,
  getPreviousUtcDate,
  getUtcDayBounds,
  parseUtcDate,
} from "./wiser-rollup.service.js";
import { OBJECT_ID_HEX_REGEX, WISER_MAX_RANGE_DAYS } from "./wiser.schema.js";

export interface WiserReportPeriodDto {
  startDate: string;
  endDate: string;
}

export interface WiserDataSourcesDto {
  historicalDaysCount: number;
  includesLiveTodayUtc: boolean;
}

export interface WiserReportBaseInput {
  merchantId: string;
  startDate: string;
  endDate: string;
  branchId?: string;
  now?: Date;
}

export interface WiserMenuEngineeringInput extends WiserReportBaseInput {
  limit: number;
}

export interface WiserBusinessHealthSummaryDto {
  period: WiserReportPeriodDto;
  branchId: string | null;
  orderCount: number;
  grossSalesMinor: number;
  netPaidMinor: number;
  averageOrderValueMinor: number;
  uniqueCustomersCount: number;
  repeatCustomersCount: number;
  repeatCustomerRatePct: number;
  dataSources: WiserDataSourcesDto;
}

export interface WiserMenuItemRankingDto {
  externalItemId: string;
  name: {
    en: string;
    ar: string;
  };
  unitsSold: number;
  grossRevenueMinor: number;
}

export interface WiserMenuEngineeringDto {
  period: WiserReportPeriodDto;
  branchId: string | null;
  limit: number;
  totalDistinctItems: number;
  topByRevenue: WiserMenuItemRankingDto[];
  bottomByRevenue: WiserMenuItemRankingDto[];
  topByUnitsSold: WiserMenuItemRankingDto[];
  bottomByUnitsSold: WiserMenuItemRankingDto[];
  dataSources: WiserDataSourcesDto;
}

export interface WiserLoyaltyRoiDto {
  period: WiserReportPeriodDto;
  branchId: string | null;
  grossSalesMinor: number;
  cashbackIssuedMinor: number;
  cashbackRedeemedMinor: number;
  redemptionRatePct: number;
  loyaltyCostPct: number;
  dataSources: WiserDataSourcesDto;
}

export interface WiserServiceDeps {
  dailyAnalyticsRepo?: Pick<DailyAnalyticsRepository, "findByDateRange">;
  ordersFacade?: {
    aggregateOrdersForWiser(
      input: AggregateOrdersForWiserInput,
    ): Promise<WiserOrdersAggregationResult>;
  };
  walletLedgerFacade?: {
    aggregateLoyaltyLedgerForWiser(
      input: AggregateLoyaltyLedgerForWiserInput,
    ): Promise<WiserLoyaltyLedgerAggregationResult>;
  };
  tenantRepo?: Pick<typeof defaultTenantRepository, "findActiveBranchById">;
  now?: () => Date;
}

export interface WiserService {
  getBusinessHealthSummary(input: WiserReportBaseInput): Promise<WiserBusinessHealthSummaryDto>;
  getMenuEngineering(input: WiserMenuEngineeringInput): Promise<WiserMenuEngineeringDto>;
  getLoyaltyRoi(input: WiserReportBaseInput): Promise<WiserLoyaltyRoiDto>;
}

interface DateRangePartition {
  historicalStartDate: string | null;
  historicalEndDate: string | null;
  historicalDaysCount: number;
  includesLiveTodayUtc: boolean;
  todayUtc: string;
}

function partitionDateRange(startDate: string, endDate: string, now: Date): DateRangePartition {
  const startParsed = parseUtcDate(startDate);
  const endParsed = parseUtcDate(endDate);

  if (startParsed.getTime() > endParsed.getTime()) {
    throw AppError.badRequest({
      en: "startDate must be less than or equal to endDate",
      ar: "يجب أن يكون تاريخ البداية أقل من أو يساوي تاريخ النهاية",
    });
  }

  const inclusiveDays =
    Math.floor((endParsed.getTime() - startParsed.getTime()) / MS_PER_UTC_DAY) + 1;
  if (inclusiveDays > WISER_MAX_RANGE_DAYS) {
    throw AppError.badRequest({
      en: `Date range cannot exceed ${WISER_MAX_RANGE_DAYS} inclusive days`,
      ar: `لا يمكن أن يتجاوز النطاق الزمني ${WISER_MAX_RANGE_DAYS} يوماً`,
    });
  }

  const todayUtc = formatUtcDate(now);
  const yesterdayUtc = getPreviousUtcDate(now);

  const includesLiveTodayUtc = startDate <= todayUtc && todayUtc <= endDate;

  if (startDate <= yesterdayUtc) {
    const historicalEndDate = endDate < yesterdayUtc ? endDate : yesterdayUtc;
    const historicalEndParsed = parseUtcDate(historicalEndDate);
    const historicalDaysCount =
      Math.floor((historicalEndParsed.getTime() - startParsed.getTime()) / MS_PER_UTC_DAY) + 1;

    return {
      historicalStartDate: startDate,
      historicalEndDate,
      historicalDaysCount,
      includesLiveTodayUtc,
      todayUtc,
    };
  }

  return {
    historicalStartDate: null,
    historicalEndDate: null,
    historicalDaysCount: 0,
    includesLiveTodayUtc,
    todayUtc,
  };
}

/**
 * Integer-safe half-up division for Average Order Value in minor units.
 */
function computeAverageOrderValueMinor(grossSalesMinor: number, orderCount: number): number {
  if (orderCount <= 0 || grossSalesMinor <= 0) {
    return 0;
  }
  const rounded = (BigInt(grossSalesMinor) * 2n + BigInt(orderCount)) / (BigInt(orderCount) * 2n);
  return Number(rounded);
}

/**
 * Integer-safe percentage rounded to 2 decimal places (returns 0 on zero denominator).
 */
function computePercentage2(numerator: number, denominator: number): number {
  if (denominator <= 0 || numerator <= 0) {
    return 0;
  }
  const scaled =
    (BigInt(numerator) * 10_000n * 2n + BigInt(denominator)) / (BigInt(denominator) * 2n);
  return Number(scaled) / 100;
}

function compareStringsAsc(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function mergeItemStatsIntoMap(
  target: Map<string, WiserMenuItemRankingDto>,
  items: DailyItemStat[],
): void {
  for (const item of items) {
    const existing = target.get(item.externalItemId);
    if (existing) {
      existing.unitsSold += item.unitsSold;
      existing.grossRevenueMinor += item.grossRevenueMinor;
      existing.name = { en: item.name.en, ar: item.name.ar };
    } else {
      target.set(item.externalItemId, {
        externalItemId: item.externalItemId,
        name: { en: item.name.en, ar: item.name.ar },
        unitsSold: item.unitsSold,
        grossRevenueMinor: item.grossRevenueMinor,
      });
    }
  }
}

export function createWiserService(deps: WiserServiceDeps = {}): WiserService {
  const dailyAnalyticsRepo = deps.dailyAnalyticsRepo ?? defaultDailyAnalyticsRepository;
  const orders = deps.ordersFacade ?? defaultOrdersFacade;
  const walletLedger = deps.walletLedgerFacade ?? defaultWalletLedgerFacade;
  const tenantRepo = deps.tenantRepo ?? defaultTenantRepository;
  const getNow = deps.now ?? (() => new Date());

  async function assertValidBranchIfProvided(
    merchantId: string,
    branchId?: string,
  ): Promise<string | null> {
    if (!branchId) {
      return null;
    }

    if (!OBJECT_ID_HEX_REGEX.test(branchId)) {
      throw AppError.badRequest({
        en: "branchId must be a valid 24-character hex ObjectId",
        ar: "يجب أن يكون معرّف الفرع صالحاً",
      });
    }

    const branch = await tenantRepo.findActiveBranchById(merchantId, branchId);
    if (!branch) {
      throw AppError.notFound({
        en: "Branch not found",
        ar: "الفرع غير موجود",
      });
    }

    return branch._id.toString();
  }

  async function loadHistoricalAndLiveOrders(
    merchantId: string,
    normalizedBranchId: string | null,
    partition: DateRangePartition,
  ): Promise<[DailyAnalyticsDocument[], WiserOrdersAggregationResult | null]> {
    return Promise.all([
      partition.historicalStartDate && partition.historicalEndDate
        ? dailyAnalyticsRepo.findByDateRange({
            merchantId,
            startDateUtc: partition.historicalStartDate,
            endDateUtc: partition.historicalEndDate,
            branchId: normalizedBranchId,
          })
        : Promise.resolve([]),
      partition.includesLiveTodayUtc
        ? (() => {
            const { startUtc, endUtc } = getUtcDayBounds(partition.todayUtc);
            return orders.aggregateOrdersForWiser({
              merchantId,
              startUtc,
              endUtc,
              branchId: normalizedBranchId ?? undefined,
            });
          })()
        : Promise.resolve(null),
    ]);
  }

  return {
    async getBusinessHealthSummary(
      input: WiserReportBaseInput,
    ): Promise<WiserBusinessHealthSummaryDto> {
      const partition = partitionDateRange(input.startDate, input.endDate, input.now ?? getNow());
      const normalizedBranchId = await assertValidBranchIfProvided(
        input.merchantId,
        input.branchId,
      );

      const [historicalRows, liveOrdersAgg] = await loadHistoricalAndLiveOrders(
        input.merchantId,
        normalizedBranchId,
        partition,
      );

      let orderCount = 0;
      let grossSalesMinor = 0;
      let netPaidMinor = 0;
      let uniqueCustomersCount = 0;
      let repeatCustomersCount = 0;

      for (const row of historicalRows) {
        orderCount += row.orderCount;
        grossSalesMinor += row.grossSalesMinor;
        netPaidMinor += row.netPaidMinor;
        uniqueCustomersCount += row.uniqueCustomersCount;
        repeatCustomersCount += row.repeatCustomersCount;
      }

      if (liveOrdersAgg) {
        orderCount += liveOrdersAgg.merchantTotals.orderCount;
        grossSalesMinor += liveOrdersAgg.merchantTotals.grossSalesMinor;
        netPaidMinor += liveOrdersAgg.merchantTotals.netPaidMinor;
        uniqueCustomersCount += liveOrdersAgg.merchantTotals.uniqueCustomersCount;
        repeatCustomersCount += liveOrdersAgg.merchantTotals.repeatCustomersCount;
      }

      return {
        period: {
          startDate: input.startDate,
          endDate: input.endDate,
        },
        branchId: normalizedBranchId,
        orderCount,
        grossSalesMinor,
        netPaidMinor,
        averageOrderValueMinor: computeAverageOrderValueMinor(grossSalesMinor, orderCount),
        uniqueCustomersCount,
        repeatCustomersCount,
        repeatCustomerRatePct: computePercentage2(repeatCustomersCount, uniqueCustomersCount),
        dataSources: {
          historicalDaysCount: partition.historicalDaysCount,
          includesLiveTodayUtc: partition.includesLiveTodayUtc,
        },
      };
    },

    async getMenuEngineering(input: WiserMenuEngineeringInput): Promise<WiserMenuEngineeringDto> {
      const partition = partitionDateRange(input.startDate, input.endDate, input.now ?? getNow());
      const normalizedBranchId = await assertValidBranchIfProvided(
        input.merchantId,
        input.branchId,
      );

      const [historicalRows, liveOrdersAgg] = await loadHistoricalAndLiveOrders(
        input.merchantId,
        normalizedBranchId,
        partition,
      );

      const mergedMap = new Map<string, WiserMenuItemRankingDto>();

      for (const row of historicalRows) {
        mergeItemStatsIntoMap(mergedMap, row.itemStats);
      }

      if (liveOrdersAgg) {
        mergeItemStatsIntoMap(mergedMap, liveOrdersAgg.merchantTotals.itemStats);
      }

      const items = Array.from(mergedMap.values());

      const topByRevenue = [...items]
        .sort(
          (a, b) =>
            b.grossRevenueMinor - a.grossRevenueMinor ||
            b.unitsSold - a.unitsSold ||
            compareStringsAsc(a.externalItemId, b.externalItemId),
        )
        .slice(0, input.limit);

      const bottomByRevenue = [...items]
        .sort(
          (a, b) =>
            a.grossRevenueMinor - b.grossRevenueMinor ||
            a.unitsSold - b.unitsSold ||
            compareStringsAsc(a.externalItemId, b.externalItemId),
        )
        .slice(0, input.limit);

      const topByUnitsSold = [...items]
        .sort(
          (a, b) =>
            b.unitsSold - a.unitsSold ||
            b.grossRevenueMinor - a.grossRevenueMinor ||
            compareStringsAsc(a.externalItemId, b.externalItemId),
        )
        .slice(0, input.limit);

      const bottomByUnitsSold = [...items]
        .sort(
          (a, b) =>
            a.unitsSold - b.unitsSold ||
            a.grossRevenueMinor - b.grossRevenueMinor ||
            compareStringsAsc(a.externalItemId, b.externalItemId),
        )
        .slice(0, input.limit);

      return {
        period: {
          startDate: input.startDate,
          endDate: input.endDate,
        },
        branchId: normalizedBranchId,
        limit: input.limit,
        totalDistinctItems: items.length,
        topByRevenue,
        bottomByRevenue,
        topByUnitsSold,
        bottomByUnitsSold,
        dataSources: {
          historicalDaysCount: partition.historicalDaysCount,
          includesLiveTodayUtc: partition.includesLiveTodayUtc,
        },
      };
    },

    async getLoyaltyRoi(input: WiserReportBaseInput): Promise<WiserLoyaltyRoiDto> {
      const partition = partitionDateRange(input.startDate, input.endDate, input.now ?? getNow());
      const normalizedBranchId = await assertValidBranchIfProvided(
        input.merchantId,
        input.branchId,
      );

      const todayBounds = partition.includesLiveTodayUtc
        ? getUtcDayBounds(partition.todayUtc)
        : null;

      const [historicalRows, liveOrdersAgg, liveLedgerAgg] = await Promise.all([
        partition.historicalStartDate && partition.historicalEndDate
          ? dailyAnalyticsRepo.findByDateRange({
              merchantId: input.merchantId,
              startDateUtc: partition.historicalStartDate,
              endDateUtc: partition.historicalEndDate,
              branchId: normalizedBranchId,
            })
          : Promise.resolve([]),
        todayBounds
          ? orders.aggregateOrdersForWiser({
              merchantId: input.merchantId,
              startUtc: todayBounds.startUtc,
              endUtc: todayBounds.endUtc,
              branchId: normalizedBranchId ?? undefined,
            })
          : Promise.resolve(null),
        todayBounds && normalizedBranchId === null
          ? walletLedger.aggregateLoyaltyLedgerForWiser({
              merchantId: input.merchantId,
              startUtc: todayBounds.startUtc,
              endUtc: todayBounds.endUtc,
            })
          : Promise.resolve(null),
      ]);

      let grossSalesMinor = 0;
      let cashbackIssuedMinor = 0;
      let cashbackRedeemedMinor = 0;

      for (const row of historicalRows) {
        grossSalesMinor += row.grossSalesMinor;
        cashbackIssuedMinor += row.cashbackIssuedMinor;
        cashbackRedeemedMinor += row.cashbackRedeemedMinor;
      }

      if (liveOrdersAgg) {
        grossSalesMinor += liveOrdersAgg.merchantTotals.grossSalesMinor;
        if (normalizedBranchId !== null) {
          cashbackIssuedMinor += liveOrdersAgg.merchantTotals.cashbackEarnedMinor;
          cashbackRedeemedMinor += liveOrdersAgg.merchantTotals.walletRedeemedMinor;
        }
      }

      if (liveLedgerAgg) {
        cashbackIssuedMinor += Math.max(0, liveLedgerAgg.cashbackIssuedMinor);
        cashbackRedeemedMinor += Math.max(0, liveLedgerAgg.cashbackRedeemedMinor);
      }

      return {
        period: {
          startDate: input.startDate,
          endDate: input.endDate,
        },
        branchId: normalizedBranchId,
        grossSalesMinor,
        cashbackIssuedMinor,
        cashbackRedeemedMinor,
        redemptionRatePct: computePercentage2(cashbackRedeemedMinor, cashbackIssuedMinor),
        loyaltyCostPct: computePercentage2(cashbackIssuedMinor, grossSalesMinor),
        dataSources: {
          historicalDaysCount: partition.historicalDaysCount,
          includesLiveTodayUtc: partition.includesLiveTodayUtc,
        },
      };
    },
  };
}

export const wiserService: WiserService = createWiserService();
