import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from "../../platform/money/minor-units.js";

export const ORDER_STATUSES = ["closed", "voided", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderItemSnapshot {
  externalItemId: string;
  name: {
    en: string;
    ar: string;
  };
  unitPriceMinor: number;
  quantity: number;
  lineTotalMinor: number;
}

export interface OrderDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  branchId: Types.ObjectId;
  externalOrderId: string;
  customerPhone: string | null;
  items: OrderItemSnapshot[];
  grossTotalMinor: number;
  discountMinor: number;
  walletRedeemedMinor: number;
  netPaidMinor: number;
  cashbackEarnedMinor: number;
  currency: SupportedCurrency;
  status: OrderStatus;
  completedAt: Date;
  createdAt: Date;
}

const orderItemSnapshotSchema = new Schema<OrderItemSnapshot>(
  {
    externalItemId: { type: String, required: true, trim: true },
    name: {
      en: { type: String, required: true, trim: true },
      ar: { type: String, required: true, trim: true },
    },
    unitPriceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "unitPriceMinor must be a non-negative integer",
      },
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "quantity must be a positive integer",
      },
    },
    lineTotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "lineTotalMinor must be a non-negative integer",
      },
    },
  },
  { _id: false },
);

const orderSchema = new Schema<OrderDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    branchId: { type: Schema.Types.ObjectId, ref: "Branch", required: true },
    externalOrderId: { type: String, required: true, trim: true, maxlength: 128 },
    customerPhone: { type: String, default: null, trim: true },
    items: {
      type: [orderItemSnapshotSchema],
      required: true,
      validate: {
        validator: (items: OrderItemSnapshot[]) => items.length >= 1 && items.length <= 200,
        message: "Order items must contain between 1 and 200 items",
      },
    },
    grossTotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "grossTotalMinor must be a non-negative integer",
      },
    },
    discountMinor: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "discountMinor must be a non-negative integer",
      },
    },
    walletRedeemedMinor: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "walletRedeemedMinor must be a non-negative integer",
      },
    },
    netPaidMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "netPaidMinor must be a non-negative integer",
      },
    },
    cashbackEarnedMinor: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "cashbackEarnedMinor must be a non-negative integer",
      },
    },
    currency: {
      type: String,
      required: true,
      enum: SUPPORTED_CURRENCIES,
    },
    status: {
      type: String,
      required: true,
      enum: ORDER_STATUSES,
      default: "closed",
    },
    completedAt: { type: Date, required: true },
  },
  {
    collection: "orders",
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// ESR unique index enforcing POS order idempotency per merchant (database.md §4.1)
orderSchema.index({ merchantId: 1, externalOrderId: 1 }, { unique: true });
// ESR index for merchant-wide UTC date-range scans (Wiser & Reconciliation)
orderSchema.index({ merchantId: 1, completedAt: -1, branchId: 1 });
// ESR index for branch-filtered UTC date-range queries (strict ESR)
orderSchema.index({ merchantId: 1, branchId: 1, completedAt: -1 });
// Note: TTL indexes are strictly prohibited on orders (database.md §4.2 Rule 2)

export const OrderModel: Model<OrderDocument> =
  (mongoose.models["Order"] as Model<OrderDocument> | undefined) ??
  mongoose.model<OrderDocument>("Order", orderSchema);
