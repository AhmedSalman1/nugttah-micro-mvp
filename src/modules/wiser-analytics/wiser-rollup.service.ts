import type { Logger } from "pino";
import type { Types } from "mongoose";
import { AppError } from "../../platform/errors/app-error.js";
import { logger as defaultLogger } from "../../platform/logging/logger.js";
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
import { UTC_DATE_STRING_REGEX } from "./daily-analytics.model.js";
import {
  dailyAnalyticsRepository as defaultDailyAnalyticsRepository,
  type DailyAnalyticsRepository,
} from "./daily-analytics.repository.js";

const MS_PER_UTC_DAY = 86_400_000;

export interface UtcDayBounds {
  startUtc: Date;
  endUtc: Date;
}

export interface RollupMerchantDayResult {
  merchantId: string;
  dateUtc: string;
  branchRollupsCount: number;
  staleBranchRollupsDeleted: number;
  merchantOrderCount: number;
  computedAt: Date;
}

export interface RollupMerchantDateRangeResult {
  merchantId: string;
  startDateUtc: string;
  endDateUtc: string;
  daysProcessed: number;
  results: RollupMerchantDayResult[];
}

export interface RunDailyRollupForAllMerchantsResult {
  dateUtc: string;
  totalMerchants: number;
  succeededCount: number;
  failedCount: number;
}

export interface OrderCreatedRollupTriggerInput {
  merchantId: Types.ObjectId | string | null;
  completedAt: Date | string | null | undefined;
  now?: Date;
}

export interface OrderCreatedRollupTriggerResult {
  triggered: boolean;
  dateUtc: string | null;
  rollupResult: RollupMerchantDayResult | null;
}

export interface WiserRollupServiceDeps {
  dailyAnalyticsRepo?: DailyAnalyticsRepository;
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
  tenantRepo?: Pick<typeof defaultTenantRepository, "findActiveMerchantIds">;
  logger?: Logger;
}

export interface WiserRollupService {
  rollupMerchantDay(
    merchantId: Types.ObjectId | string,
    dateUtc: string,
    now?: Date,
  ): Promise<RollupMerchantDayResult>;
  rollupMerchantDateRange(
    merchantId: Types.ObjectId | string,
    startDateUtc: string,
    endDateUtc: string,
    now?: Date,
  ): Promise<RollupMerchantDateRangeResult>;
  runDailyRollupForAllMerchants(now?: Date): Promise<RunDailyRollupForAllMerchantsResult>;
  handleOrderCreatedForHistoricalSelfHeal(
    input: OrderCreatedRollupTriggerInput,
  ): Promise<OrderCreatedRollupTriggerResult>;
}

/**
 * Formats a Date into canonical UTC calendar string `YYYY-MM-DD`.
 */
export function formatUtcDate(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    throw AppError.badRequest({
      en: "Invalid UTC date value",
      ar: "قيمة التاريخ بتوقيت UTC غير صالحة",
    });
  }
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Parses and validates a `YYYY-MM-DD` UTC date string, rejecting impossible calendar dates
 * such as `2026-02-30`.
 */
export function parseUtcDate(dateUtc: string): Date {
  if (!UTC_DATE_STRING_REGEX.test(dateUtc)) {
    throw AppError.badRequest({
      en: `Invalid dateUtc "${dateUtc}"; expected YYYY-MM-DD format`,
      ar: `تاريخ UTC غير صالح "${dateUtc}"؛ الصيغة المطلوبة هي YYYY-MM-DD`,
    });
  }

  const parsed = new Date(`${dateUtc}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || formatUtcDate(parsed) !== dateUtc) {
    throw AppError.badRequest({
      en: `Invalid calendar dateUtc "${dateUtc}"`,
      ar: `تاريخ تقويمي غير صالح "${dateUtc}"`,
    });
  }

  return parsed;
}

/**
 * Returns the half-open UTC day interval `[startUtc, endUtc)` for `dateUtc` (`YYYY-MM-DD`).
 */
export function getUtcDayBounds(dateUtc: string): UtcDayBounds {
  const startUtc = parseUtcDate(dateUtc);
  const endUtc = new Date(startUtc.getTime() + MS_PER_UTC_DAY);
  return { startUtc, endUtc };
}

/**
 * Returns the previous completed UTC calendar date (`YYYY-MM-DD`) relative to `now`.
 */
export function getPreviousUtcDate(now: Date = new Date()): string {
  const todayStart = parseUtcDate(formatUtcDate(now));
  return formatUtcDate(new Date(todayStart.getTime() - MS_PER_UTC_DAY));
}

/**
 * Returns true iff `dateUtc` is a valid UTC date strictly before today's UTC date.
 */
export function isCompletedUtcDay(dateUtc: string, now: Date = new Date()): boolean {
  parseUtcDate(dateUtc);
  const todayUtc = formatUtcDate(now);
  return dateUtc < todayUtc;
}

export function createWiserRollupService(deps: WiserRollupServiceDeps = {}): WiserRollupService {
  const dailyAnalyticsRepo = deps.dailyAnalyticsRepo ?? defaultDailyAnalyticsRepository;
  const orders = deps.ordersFacade ?? defaultOrdersFacade;
  const walletLedger = deps.walletLedgerFacade ?? defaultWalletLedgerFacade;
  const tenantRepo = deps.tenantRepo ?? defaultTenantRepository;
  const log = deps.logger ?? defaultLogger;

  const service: WiserRollupService = {
    async rollupMerchantDay(
      merchantId: Types.ObjectId | string,
      dateUtc: string,
      now: Date = new Date(),
    ): Promise<RollupMerchantDayResult> {
      if (!isCompletedUtcDay(dateUtc, now)) {
        throw AppError.badRequest({
          en: `Cannot roll up current or future UTC date "${dateUtc}"; only completed UTC days may be rolled up`,
          ar: `لا يمكن تجميع بيانات اليوم الحالي أو تاريخ مستقبلي "${dateUtc}"؛ يُسمح فقط بتجميع الأيام المكتملة بتوقيت UTC`,
        });
      }

      const merchantIdStr = merchantId.toString();
      const { startUtc, endUtc } = getUtcDayBounds(dateUtc);

      const [ordersAgg, ledgerAgg] = await Promise.all([
        orders.aggregateOrdersForWiser({
          merchantId: merchantIdStr,
          startUtc,
          endUtc,
        }),
        walletLedger.aggregateLoyaltyLedgerForWiser({
          merchantId: merchantIdStr,
          startUtc,
          endUtc,
        }),
      ]);

      const computedAt = now;

      // 1. Upsert one branch-level daily_analytics document per active branch with closed orders
      for (const branch of ordersAgg.branches) {
        await dailyAnalyticsRepo.upsertDailyRollup({
          merchantId: merchantIdStr,
          branchId: branch.branchId,
          dateUtc,
          orderCount: branch.orderCount,
          grossSalesMinor: branch.grossSalesMinor,
          netPaidMinor: branch.netPaidMinor,
          uniqueCustomersCount: branch.uniqueCustomersCount,
          repeatCustomersCount: branch.repeatCustomersCount,
          cashbackIssuedMinor: branch.cashbackEarnedMinor,
          cashbackRedeemedMinor: branch.walletRedeemedMinor,
          itemStats: branch.itemStats,
          computedAt,
        });
      }

      // Remove any stale branch-level rollup rows if all orders for a branch were later voided/refunded
      const staleBranchRollupsDeleted = await dailyAnalyticsRepo.deleteStaleBranchRollups(
        merchantIdStr,
        dateUtc,
        ordersAgg.branches.map((branch) => branch.branchId),
      );

      // 2. Upsert the merchant-level daily_analytics document (branchId: null) with
      // deduplicated merchant-wide customer counts and ledger-exact loyalty figures (P005 AC3)
      await dailyAnalyticsRepo.upsertDailyRollup({
        merchantId: merchantIdStr,
        branchId: null,
        dateUtc,
        orderCount: ordersAgg.merchantTotals.orderCount,
        grossSalesMinor: ordersAgg.merchantTotals.grossSalesMinor,
        netPaidMinor: ordersAgg.merchantTotals.netPaidMinor,
        uniqueCustomersCount: ordersAgg.merchantTotals.uniqueCustomersCount,
        repeatCustomersCount: ordersAgg.merchantTotals.repeatCustomersCount,
        cashbackIssuedMinor: Math.max(0, ledgerAgg.cashbackIssuedMinor),
        cashbackRedeemedMinor: Math.max(0, ledgerAgg.cashbackRedeemedMinor),
        itemStats: ordersAgg.merchantTotals.itemStats,
        computedAt,
      });

      return {
        merchantId: merchantIdStr,
        dateUtc,
        branchRollupsCount: ordersAgg.branches.length,
        staleBranchRollupsDeleted,
        merchantOrderCount: ordersAgg.merchantTotals.orderCount,
        computedAt,
      };
    },

    async rollupMerchantDateRange(
      merchantId: Types.ObjectId | string,
      startDateUtc: string,
      endDateUtc: string,
      now: Date = new Date(),
    ): Promise<RollupMerchantDateRangeResult> {
      const startDate = parseUtcDate(startDateUtc);
      const endDate = parseUtcDate(endDateUtc);

      if (startDate.getTime() > endDate.getTime()) {
        throw AppError.badRequest({
          en: "startDateUtc must be less than or equal to endDateUtc",
          ar: "يجب أن يكون تاريخ البداية أقل من أو يساوي تاريخ النهاية",
        });
      }

      if (!isCompletedUtcDay(endDateUtc, now)) {
        throw AppError.badRequest({
          en: `endDateUtc "${endDateUtc}" must be a completed past UTC day`,
          ar: `يجب أن يكون تاريخ النهاية "${endDateUtc}" يوماً مكتملاً سابقاً بتوقيت UTC`,
        });
      }

      const merchantIdStr = merchantId.toString();
      const results: RollupMerchantDayResult[] = [];

      for (
        let cursorMs = startDate.getTime();
        cursorMs <= endDate.getTime();
        cursorMs += MS_PER_UTC_DAY
      ) {
        const dayUtc = formatUtcDate(new Date(cursorMs));
        const dayResult = await service.rollupMerchantDay(merchantIdStr, dayUtc, now);
        results.push(dayResult);
      }

      return {
        merchantId: merchantIdStr,
        startDateUtc,
        endDateUtc,
        daysProcessed: results.length,
        results,
      };
    },

    async runDailyRollupForAllMerchants(
      now: Date = new Date(),
    ): Promise<RunDailyRollupForAllMerchantsResult> {
      const dateUtc = getPreviousUtcDate(now);
      const merchantIds = await tenantRepo.findActiveMerchantIds();

      let succeededCount = 0;
      let failedCount = 0;

      for (const merchantId of merchantIds) {
        try {
          await service.rollupMerchantDay(merchantId, dateUtc, now);
          succeededCount += 1;
        } catch (err: unknown) {
          failedCount += 1;
          log.error(
            {
              err,
              merchantId: merchantId.toString(),
              dateUtc,
            },
            "Failed to roll up daily_analytics for merchant; continuing with remaining merchants",
          );
        }
      }

      return {
        dateUtc,
        totalMerchants: merchantIds.length,
        succeededCount,
        failedCount,
      };
    },

    async handleOrderCreatedForHistoricalSelfHeal(
      input: OrderCreatedRollupTriggerInput,
    ): Promise<OrderCreatedRollupTriggerResult> {
      const now = input.now ?? new Date();
      if (!input.merchantId || !input.completedAt) {
        return { triggered: false, dateUtc: null, rollupResult: null };
      }

      const completedAtDate =
        input.completedAt instanceof Date ? input.completedAt : new Date(input.completedAt);
      if (Number.isNaN(completedAtDate.getTime())) {
        return { triggered: false, dateUtc: null, rollupResult: null };
      }

      const orderDateUtc = formatUtcDate(completedAtDate);
      if (!isCompletedUtcDay(orderDateUtc, now)) {
        return { triggered: false, dateUtc: orderDateUtc, rollupResult: null };
      }

      const rollupResult = await service.rollupMerchantDay(input.merchantId, orderDateUtc, now);
      return {
        triggered: true,
        dateUtc: orderDateUtc,
        rollupResult,
      };
    },
  };

  return service;
}

export const wiserRollupService: WiserRollupService = createWiserRollupService();
