import { type ClientSession, Types } from "mongoose";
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
