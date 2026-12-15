import { type ClientSession, type PipelineStage, Types } from "mongoose";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import {
  OrderModel,
  type OrderDocument,
  type OrderItemSnapshot,
  type OrderStatus,
} from "./order.model.js";

export interface CreateOrderRecordInput {
  merchantId: Types.ObjectId | string;
  branchId: Types.ObjectId | string;
  externalOrderId: string;
  customerPhone: string | null;
  items: OrderItemSnapshot[];
  grossTotalMinor: number;
  discountMinor: number;
  walletRedeemedMinor: number;
  netPaidMinor: number;
  cashbackEarnedMinor: number;
  currency: SupportedCurrency;
  status?: OrderStatus;
  completedAt: Date;
}

export interface FindOrdersByDateRangeQuery {
  merchantId: Types.ObjectId | string;
  startUtc: Date;
  endUtc: Date;
  branchId?: Types.ObjectId | string;
}

export interface AggregateOrdersForWiserQuery {
  merchantId: Types.ObjectId | string;
  startUtc: Date;
  endUtc: Date;
  branchId?: Types.ObjectId | string;
}

export interface WiserOrderItemStatRecord {
  externalItemId: string;
  name: {
    en: string;
    ar: string;
  };
  unitsSold: number;
  grossRevenueMinor: number;
}

export interface WiserOrderBranchAggregationRecord {
  branchId: string;
  orderCount: number;
  grossSalesMinor: number;
  netPaidMinor: number;
  cashbackEarnedMinor: number;
  walletRedeemedMinor: number;
  uniqueCustomersCount: number;
  repeatCustomersCount: number;
  itemStats: WiserOrderItemStatRecord[];
}

export interface WiserOrderTotalsAggregationRecord {
  orderCount: number;
  grossSalesMinor: number;
  netPaidMinor: number;
  cashbackEarnedMinor: number;
  walletRedeemedMinor: number;
  uniqueCustomersCount: number;
  repeatCustomersCount: number;
  itemStats: WiserOrderItemStatRecord[];
}

export interface WiserOrdersAggregationRecord {
  branches: WiserOrderBranchAggregationRecord[];
  merchantTotals: WiserOrderTotalsAggregationRecord;
}

export interface OrderRepository {
  createOrder(input: CreateOrderRecordInput, session?: ClientSession): Promise<OrderDocument>;
  findByExternalOrderId(
    merchantId: Types.ObjectId | string,
    externalOrderId: string,
    session?: ClientSession,
  ): Promise<OrderDocument | null>;
  findByDateRange(
    query: FindOrdersByDateRangeQuery,
    session?: ClientSession,
  ): Promise<OrderDocument[]>;
  aggregateForWiser(
    query: AggregateOrdersForWiserQuery,
    session?: ClientSession,
  ): Promise<WiserOrdersAggregationRecord>;
  updateStatusByExternalOrderId(
    merchantId: Types.ObjectId | string,
    externalOrderId: string,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
    session?: ClientSession,
  ): Promise<OrderDocument | null>;
}

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

interface BranchOrderTotalRow {
  _id: Types.ObjectId;
  orderCount: number;
  grossSalesMinor: number;
  netPaidMinor: number;
  cashbackEarnedMinor: number;
  walletRedeemedMinor: number;
}

interface BranchCustomerCountRow {
  _id: Types.ObjectId;
  uniqueCustomersCount: number;
  repeatCustomersCount: number;
}

interface MerchantCustomerCountRow {
  _id: null;
  uniqueCustomersCount: number;
  repeatCustomersCount: number;
}

interface BranchItemStatRow {
  _id: {
    branchId: Types.ObjectId;
    externalItemId: string;
  };
  name: {
    en: string;
    ar: string;
  };
  unitsSold: number;
  grossRevenueMinor: number;
}

interface WiserOrdersFacetResult {
  branchOrderTotals: BranchOrderTotalRow[];
  branchCustomerCounts: BranchCustomerCountRow[];
  merchantCustomerCounts: MerchantCustomerCountRow[];
  branchItemStats: BranchItemStatRow[];
}

export function buildOrdersWiserPipeline(query: AggregateOrdersForWiserQuery): PipelineStage[] {
  const matchFilter: Record<string, unknown> = {
    merchantId: toObjectId(query.merchantId),
    completedAt: {
      $gte: query.startUtc,
      $lt: query.endUtc,
    },
    status: "closed",
  };

  if (query.branchId !== undefined) {
    matchFilter["branchId"] = toObjectId(query.branchId);
  }

  return [
    { $match: matchFilter },
    {
      $facet: {
        branchOrderTotals: [
          {
            $group: {
              _id: "$branchId",
              orderCount: { $sum: 1 },
              grossSalesMinor: { $sum: "$grossTotalMinor" },
              netPaidMinor: { $sum: "$netPaidMinor" },
              cashbackEarnedMinor: { $sum: "$cashbackEarnedMinor" },
              walletRedeemedMinor: { $sum: "$walletRedeemedMinor" },
            },
          },
          { $sort: { _id: 1 } },
        ],
        branchCustomerCounts: [
          { $match: { customerPhone: { $type: "string", $ne: "" } } },
          {
            $group: {
              _id: { branchId: "$branchId", customerPhone: "$customerPhone" },
              orderCount: { $sum: 1 },
            },
          },
          {
            $group: {
              _id: "$_id.branchId",
              uniqueCustomersCount: { $sum: 1 },
              repeatCustomersCount: {
                $sum: { $cond: [{ $gte: ["$orderCount", 2] }, 1, 0] },
              },
            },
          },
        ],
        merchantCustomerCounts: [
          { $match: { customerPhone: { $type: "string", $ne: "" } } },
          {
            $group: {
              _id: "$customerPhone",
              orderCount: { $sum: 1 },
            },
          },
          {
            $group: {
              _id: null,
              uniqueCustomersCount: { $sum: 1 },
              repeatCustomersCount: {
                $sum: { $cond: [{ $gte: ["$orderCount", 2] }, 1, 0] },
              },
            },
          },
        ],
        branchItemStats: [
          { $unwind: "$items" },
          {
            $group: {
              _id: { branchId: "$branchId", externalItemId: "$items.externalItemId" },
              name: { $last: "$items.name" },
              unitsSold: { $sum: "$items.quantity" },
              grossRevenueMinor: { $sum: "$items.lineTotalMinor" },
            },
          },
          {
            $sort: {
              grossRevenueMinor: -1,
              unitsSold: -1,
              "_id.externalItemId": 1,
            },
          },
        ],
      },
    },
  ];
}

function sortItemStats(items: WiserOrderItemStatRecord[]): WiserOrderItemStatRecord[] {
  return items.sort((a, b) => {
    if (b.grossRevenueMinor !== a.grossRevenueMinor) {
      return b.grossRevenueMinor - a.grossRevenueMinor;
    }
    if (b.unitsSold !== a.unitsSold) {
      return b.unitsSold - a.unitsSold;
    }
    return a.externalItemId.localeCompare(b.externalItemId);
  });
}

export const orderRepository: OrderRepository = {
  async createOrder(
    input: CreateOrderRecordInput,
    session?: ClientSession,
  ): Promise<OrderDocument> {
    const docs = await OrderModel.create(
      [
        {
          merchantId: toObjectId(input.merchantId),
          branchId: toObjectId(input.branchId),
          externalOrderId: input.externalOrderId,
          customerPhone: input.customerPhone,
          items: input.items,
          grossTotalMinor: input.grossTotalMinor,
          discountMinor: input.discountMinor,
          walletRedeemedMinor: input.walletRedeemedMinor,
          netPaidMinor: input.netPaidMinor,
          cashbackEarnedMinor: input.cashbackEarnedMinor,
          currency: input.currency,
          status: input.status ?? "closed",
          completedAt: input.completedAt,
        },
      ],
      session ? { session } : undefined,
    );

    const created = docs[0];
    if (!created) {
      throw new Error("Failed to create order document");
    }
    return created;
  },

  async findByExternalOrderId(
    merchantId: Types.ObjectId | string,
    externalOrderId: string,
    session?: ClientSession,
  ): Promise<OrderDocument | null> {
    return OrderModel.findOne({
      merchantId: toObjectId(merchantId),
      externalOrderId,
    })
      .session(session ?? null)
      .exec();
  },

  async findByDateRange(
    query: FindOrdersByDateRangeQuery,
    session?: ClientSession,
  ): Promise<OrderDocument[]> {
    const filter: Record<string, unknown> = {
      merchantId: toObjectId(query.merchantId),
      completedAt: {
        $gte: query.startUtc,
        $lt: query.endUtc,
      },
    };

    if (query.branchId !== undefined) {
      filter["branchId"] = toObjectId(query.branchId);
    }

    return OrderModel.find(filter)
      .sort({ completedAt: -1 })
      .session(session ?? null)
      .exec();
  },

  async aggregateForWiser(
    query: AggregateOrdersForWiserQuery,
    session?: ClientSession,
  ): Promise<WiserOrdersAggregationRecord> {
    const pipeline = buildOrdersWiserPipeline(query);
    const aggregateQuery = OrderModel.aggregate<WiserOrdersFacetResult>(pipeline);
    if (session) {
      aggregateQuery.session(session);
    }

    const [facet] = await aggregateQuery.exec();
    if (!facet) {
      return {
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
      };
    }

    const branchCustomerMap = new Map<
      string,
      { uniqueCustomersCount: number; repeatCustomersCount: number }
    >();
    for (const row of facet.branchCustomerCounts) {
      branchCustomerMap.set(row._id.toString(), {
        uniqueCustomersCount: row.uniqueCustomersCount,
        repeatCustomersCount: row.repeatCustomersCount,
      });
    }

    const branchItemsMap = new Map<string, WiserOrderItemStatRecord[]>();
    const merchantItemsMap = new Map<string, WiserOrderItemStatRecord>();

    for (const row of facet.branchItemStats) {
      const branchId = row._id.branchId.toString();
      const itemRecord: WiserOrderItemStatRecord = {
        externalItemId: row._id.externalItemId,
        name: { en: row.name.en, ar: row.name.ar },
        unitsSold: row.unitsSold,
        grossRevenueMinor: row.grossRevenueMinor,
      };

      const existingBranchItems = branchItemsMap.get(branchId);
      if (existingBranchItems) {
        existingBranchItems.push(itemRecord);
      } else {
        branchItemsMap.set(branchId, [itemRecord]);
      }

      const existingMerchantItem = merchantItemsMap.get(row._id.externalItemId);
      if (existingMerchantItem) {
        existingMerchantItem.unitsSold += row.unitsSold;
        existingMerchantItem.grossRevenueMinor += row.grossRevenueMinor;
      } else {
        merchantItemsMap.set(row._id.externalItemId, {
          externalItemId: row._id.externalItemId,
          name: { en: row.name.en, ar: row.name.ar },
          unitsSold: row.unitsSold,
          grossRevenueMinor: row.grossRevenueMinor,
        });
      }
    }

    let totalOrderCount = 0;
    let totalGrossSalesMinor = 0;
    let totalNetPaidMinor = 0;
    let totalCashbackEarnedMinor = 0;
    let totalWalletRedeemedMinor = 0;

    const branches: WiserOrderBranchAggregationRecord[] = facet.branchOrderTotals.map((row) => {
      const branchId = row._id.toString();
      const customerCounts = branchCustomerMap.get(branchId) ?? {
        uniqueCustomersCount: 0,
        repeatCustomersCount: 0,
      };
      const itemStats = sortItemStats(branchItemsMap.get(branchId) ?? []);

      totalOrderCount += row.orderCount;
      totalGrossSalesMinor += row.grossSalesMinor;
      totalNetPaidMinor += row.netPaidMinor;
      totalCashbackEarnedMinor += row.cashbackEarnedMinor;
      totalWalletRedeemedMinor += row.walletRedeemedMinor;

      return {
        branchId,
        orderCount: row.orderCount,
        grossSalesMinor: row.grossSalesMinor,
        netPaidMinor: row.netPaidMinor,
        cashbackEarnedMinor: row.cashbackEarnedMinor,
        walletRedeemedMinor: row.walletRedeemedMinor,
        uniqueCustomersCount: customerCounts.uniqueCustomersCount,
        repeatCustomersCount: customerCounts.repeatCustomersCount,
        itemStats,
      };
    });

    const merchantCustomerCounts = facet.merchantCustomerCounts[0] ?? {
      uniqueCustomersCount: 0,
      repeatCustomersCount: 0,
    };

    return {
      branches,
      merchantTotals: {
        orderCount: totalOrderCount,
        grossSalesMinor: totalGrossSalesMinor,
        netPaidMinor: totalNetPaidMinor,
        cashbackEarnedMinor: totalCashbackEarnedMinor,
        walletRedeemedMinor: totalWalletRedeemedMinor,
        uniqueCustomersCount: merchantCustomerCounts.uniqueCustomersCount,
        repeatCustomersCount: merchantCustomerCounts.repeatCustomersCount,
        itemStats: sortItemStats(Array.from(merchantItemsMap.values())),
      },
    };
  },

  async updateStatusByExternalOrderId(
    merchantId: Types.ObjectId | string,
    externalOrderId: string,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
    session?: ClientSession,
  ): Promise<OrderDocument | null> {
    return OrderModel.findOneAndUpdate(
      {
        merchantId: toObjectId(merchantId),
        externalOrderId,
        status: fromStatus,
      },
      {
        $set: { status: toStatus },
      },
      {
        new: true,
        session,
      },
    ).exec();
  },
};
