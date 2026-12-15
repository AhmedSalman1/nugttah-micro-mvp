import type { Request, Response } from "express";
import { AppError } from "../../platform/errors/app-error.js";
import { sendEnvelope } from "../../platform/http/envelope.js";
import type { ValidatedRequestData } from "../../platform/http/validate.middleware.js";
import { fromMinorUnits, type SupportedCurrency } from "../../platform/money/minor-units.js";
import type { WiserBaseQueryDto, WiserMenuEngineeringQueryDto } from "./wiser.schema.js";
import {
  wiserService as defaultWiserService,
  type WiserMenuItemRankingDto,
  type WiserService,
} from "./wiser.service.js";

interface ResolvedMerchantPartner {
  merchantId: string;
  currency: SupportedCurrency;
}

function requireMerchantPartner(req: Request): ResolvedMerchantPartner {
  if (!req.partner) {
    throw AppError.unauthorized({
      en: "Invalid or missing partner authorization token",
      ar: "رمز مصادقة الشريك مفقود أو غير صالح",
    });
  }

  if (req.partner.role !== "merchant_partner" || !req.partner.merchantId || !req.partner.currency) {
    throw AppError.forbidden({
      en: "Insufficient permissions for this operation",
      ar: "ليست لديك الصلاحية الكافية لتنفيذ هذه العملية",
    });
  }

  return {
    merchantId: req.partner.merchantId,
    currency: req.partner.currency,
  };
}

function getValidatedQuery<T>(res: Response): T {
  const validated = res.locals["validated"] as ValidatedRequestData | undefined;
  return validated?.query as T;
}

function mapMenuItemRanking(item: WiserMenuItemRankingDto, currency: SupportedCurrency) {
  return {
    externalItemId: item.externalItemId,
    name: item.name,
    unitsSold: item.unitsSold,
    grossRevenueMinor: item.grossRevenueMinor,
    grossRevenue: fromMinorUnits(item.grossRevenueMinor, currency),
  };
}

export interface WiserControllerDeps {
  wiserSvc?: WiserService;
}

export function createWiserController(deps: WiserControllerDeps = {}) {
  const wiserSvc = deps.wiserSvc ?? defaultWiserService;

  return {
    getBusinessHealth: async (req: Request, res: Response): Promise<void> => {
      const partner = requireMerchantPartner(req);
      const query = getValidatedQuery<WiserBaseQueryDto>(res);

      const summary = await wiserSvc.getBusinessHealthSummary({
        merchantId: partner.merchantId,
        startDate: query.startDate,
        endDate: query.endDate,
        branchId: query.branchId,
      });

      sendEnvelope(
        res,
        200,
        {
          en: "Business health summary retrieved successfully",
          ar: "تم استرجاع ملخص الأداء التجاري بنجاح",
        },
        {
          period: summary.period,
          branchId: summary.branchId,
          currency: partner.currency,
          orderCount: summary.orderCount,
          grossSalesMinor: summary.grossSalesMinor,
          grossSales: fromMinorUnits(summary.grossSalesMinor, partner.currency),
          netPaidMinor: summary.netPaidMinor,
          netPaid: fromMinorUnits(summary.netPaidMinor, partner.currency),
          averageOrderValueMinor: summary.averageOrderValueMinor,
          averageOrderValue: fromMinorUnits(summary.averageOrderValueMinor, partner.currency),
          uniqueCustomersCount: summary.uniqueCustomersCount,
          repeatCustomersCount: summary.repeatCustomersCount,
          repeatCustomerRatePct: summary.repeatCustomerRatePct,
          dataSources: summary.dataSources,
        },
      );
    },

    getMenuEngineering: async (req: Request, res: Response): Promise<void> => {
      const partner = requireMerchantPartner(req);
      const query = getValidatedQuery<WiserMenuEngineeringQueryDto>(res);

      const report = await wiserSvc.getMenuEngineering({
        merchantId: partner.merchantId,
        startDate: query.startDate,
        endDate: query.endDate,
        branchId: query.branchId,
        limit: query.limit,
      });

      sendEnvelope(
        res,
        200,
        {
          en: "Menu engineering report retrieved successfully",
          ar: "تم استرجاع تقرير هندسة القائمة بنجاح",
        },
        {
          period: report.period,
          branchId: report.branchId,
          currency: partner.currency,
          limit: report.limit,
          totalDistinctItems: report.totalDistinctItems,
          topByRevenue: report.topByRevenue.map((item) =>
            mapMenuItemRanking(item, partner.currency),
          ),
          bottomByRevenue: report.bottomByRevenue.map((item) =>
            mapMenuItemRanking(item, partner.currency),
          ),
          topByUnitsSold: report.topByUnitsSold.map((item) =>
            mapMenuItemRanking(item, partner.currency),
          ),
          bottomByUnitsSold: report.bottomByUnitsSold.map((item) =>
            mapMenuItemRanking(item, partner.currency),
          ),
          dataSources: report.dataSources,
        },
      );
    },

    getLoyaltyRoi: async (req: Request, res: Response): Promise<void> => {
      const partner = requireMerchantPartner(req);
      const query = getValidatedQuery<WiserBaseQueryDto>(res);

      const report = await wiserSvc.getLoyaltyRoi({
        merchantId: partner.merchantId,
        startDate: query.startDate,
        endDate: query.endDate,
        branchId: query.branchId,
      });

      sendEnvelope(
        res,
        200,
        {
          en: "Loyalty ROI report retrieved successfully",
          ar: "تم استرجاع تقرير عائد الاستثمار في الولاء بنجاح",
        },
        {
          period: report.period,
          branchId: report.branchId,
          currency: partner.currency,
          grossSalesMinor: report.grossSalesMinor,
          grossSales: fromMinorUnits(report.grossSalesMinor, partner.currency),
          cashbackIssuedMinor: report.cashbackIssuedMinor,
          cashbackIssued: fromMinorUnits(report.cashbackIssuedMinor, partner.currency),
          cashbackRedeemedMinor: report.cashbackRedeemedMinor,
          cashbackRedeemed: fromMinorUnits(report.cashbackRedeemedMinor, partner.currency),
          redemptionRatePct: report.redemptionRatePct,
          loyaltyCostPct: report.loyaltyCostPct,
          dataSources: report.dataSources,
        },
      );
    },
  };
}
