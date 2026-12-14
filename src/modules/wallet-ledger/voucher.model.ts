import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from "../../platform/money/minor-units.js";

export const VOUCHER_STATUSES = ["active", "redeemed", "expired"] as const;
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

export interface VoucherDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  code: string;
  status: VoucherStatus;
  valueMinor: number;
  currency: SupportedCurrency;
  expiresAt: Date;
  redeemedAt: Date | null;
  redeemedOrderRef: string | null;
  createdAt: Date;
}

const voucherSchema = new Schema<VoucherDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    code: { type: String, required: true, trim: true },
    status: {
      type: String,
      required: true,
      enum: VOUCHER_STATUSES,
      default: "active",
    },
    valueMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "valueMinor must be a positive integer",
      },
    },
    currency: {
      type: String,
      required: true,
      enum: SUPPORTED_CURRENCIES,
    },
    expiresAt: { type: Date, required: true },
    redeemedAt: { type: Date, default: null },
    redeemedOrderRef: { type: String, trim: true, default: null },
  },
  {
    collection: "vouchers",
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// ESR unique index for tenant-scoped voucher lookup & atomic single-use redemption (database.md §4.1)
voucherSchema.index({ merchantId: 1, code: 1 }, { unique: true });

export const VoucherModel: Model<VoucherDocument> =
  (mongoose.models["Voucher"] as Model<VoucherDocument> | undefined) ??
  mongoose.model<VoucherDocument>("Voucher", voucherSchema);
