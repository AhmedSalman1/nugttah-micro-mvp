import { type ClientSession, Types } from "mongoose";
import {
  DailyAnalyticsModel,
  type DailyAnalyticsDocument,
  type DailyItemStat,
} from "./daily-analytics.model.js";

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

export interface UpsertDailyAnalyticsInput {
  merchantId: Types.ObjectId | string;
  branchId: Types.ObjectId | string | null;
  dateUtc: string;
  orderCount: number;
  grossSalesMinor: number;
  netPaidMinor: number;
  uniqueCustomersCount: number;
  repeatCustomersCount: number;
  cashbackIssuedMinor: number;
  cashbackRedeemedMinor: number;
  itemStats: DailyItemStat[];
  computedAt: Date;
}

export interface FindDailyAnalyticsByDateRangeQuery {
  merchantId: Types.ObjectId | string;
  startDateUtc: string;
  endDateUtc: string;
  branchId?: Types.ObjectId | string | null;
}

export interface DailyAnalyticsRepository {
  upsertDailyRollup(
    input: UpsertDailyAnalyticsInput,
    session?: ClientSession,
  ): Promise<DailyAnalyticsDocument>;
  findByDateRange(
    query: FindDailyAnalyticsByDateRangeQuery,
    session?: ClientSession,
  ): Promise<DailyAnalyticsDocument[]>;
  deleteStaleBranchRollups(
    merchantId: Types.ObjectId | string,
    dateUtc: string,
    activeBranchIds: Array<Types.ObjectId | string>,
    session?: ClientSession,
  ): Promise<number>;
}

export const dailyAnalyticsRepository: DailyAnalyticsRepository = {
  async upsertDailyRollup(
    input: UpsertDailyAnalyticsInput,
    session?: ClientSession,
  ): Promise<DailyAnalyticsDocument> {
    const merchantObjectId = toObjectId(input.merchantId);
    const branchObjectId = input.branchId === null ? null : toObjectId(input.branchId);

    const doc = await DailyAnalyticsModel.findOneAndUpdate(
      {
        merchantId: merchantObjectId,
        dateUtc: input.dateUtc,
        branchId: branchObjectId,
      },
      {
        $set: {
          orderCount: input.orderCount,
          grossSalesMinor: input.grossSalesMinor,
          netPaidMinor: input.netPaidMinor,
          uniqueCustomersCount: input.uniqueCustomersCount,
          repeatCustomersCount: input.repeatCustomersCount,
          cashbackIssuedMinor: input.cashbackIssuedMinor,
          cashbackRedeemedMinor: input.cashbackRedeemedMinor,
          itemStats: input.itemStats,
          computedAt: input.computedAt,
        },
        $setOnInsert: {
          merchantId: merchantObjectId,
          dateUtc: input.dateUtc,
          branchId: branchObjectId,
        },
      },
      {
        upsert: true,
        new: true,
        runValidators: true,
        setDefaultsOnInsert: true,
        session,
      },
    ).exec();

    if (!doc) {
      throw new Error("Failed to upsert daily_analytics rollup document");
    }
    return doc;
  },

  async findByDateRange(
    query: FindDailyAnalyticsByDateRangeQuery,
    session?: ClientSession,
  ): Promise<DailyAnalyticsDocument[]> {
    const filter: Record<string, unknown> = {
      merchantId: toObjectId(query.merchantId),
      dateUtc: {
        $gte: query.startDateUtc,
        $lte: query.endDateUtc,
      },
    };

    if (query.branchId !== undefined) {
      filter["branchId"] = query.branchId === null ? null : toObjectId(query.branchId);
    }

    return DailyAnalyticsModel.find(filter)
      .sort({ dateUtc: 1 })
      .session(session ?? null)
      .exec();
  },

  async deleteStaleBranchRollups(
    merchantId: Types.ObjectId | string,
    dateUtc: string,
    activeBranchIds: Array<Types.ObjectId | string>,
    session?: ClientSession,
  ): Promise<number> {
    const activeIds = activeBranchIds.map(toObjectId);
    const result = await DailyAnalyticsModel.deleteMany(
      {
        merchantId: toObjectId(merchantId),
        dateUtc,
        branchId: {
          $ne: null,
          $nin: activeIds,
        },
      },
      session ? { session } : undefined,
    ).exec();

    return result.deletedCount;
  },
};
