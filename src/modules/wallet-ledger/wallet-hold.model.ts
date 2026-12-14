import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from "../../platform/money/minor-units.js";

export const WALLET_HOLD_STATUSES = ["held", "completed", "released"] as const;
export type WalletHoldStatus = (typeof WALLET_HOLD_STATUSES)[number];

export const WALLET_HOLD_RELEASE_REASONS = ["cancelled", "expired"] as const;
export type WalletHoldReleaseReason = (typeof WALLET_HOLD_RELEASE_REASONS)[number];

export interface WalletHoldDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  customerPhone: string;
  idempotencyKey: string;
  orderTotalMinor: number;
  amountMinor: number;
  remainingDueMinor: number;
  currency: SupportedCurrency;
  status: WalletHoldStatus;
  expiresAt: Date;
  completedAt: Date | null;
  releasedAt: Date | null;
  releaseReason: WalletHoldReleaseReason | null;
  createdAt: Date;
  updatedAt: Date;
}

const walletHoldSchema = new Schema<WalletHoldDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    customerPhone: { type: String, required: true, trim: true },
    idempotencyKey: { type: String, required: true, trim: true },
    orderTotalMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "orderTotalMinor must be a positive integer",
      },
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "amountMinor must be a positive integer",
      },
    },
    remainingDueMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "remainingDueMinor must be a non-negative integer",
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
      enum: WALLET_HOLD_STATUSES,
      default: "held",
    },
    expiresAt: { type: Date, required: true },
    completedAt: { type: Date, default: null },
    releasedAt: { type: Date, default: null },
    releaseReason: {
      type: String,
      enum: [...WALLET_HOLD_RELEASE_REASONS, null],
      default: null,
    },
  },
  {
    collection: "wallet_holds",
    timestamps: true,
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// ESR unique index for idempotent wallet hold placement (database.md §4.1)
walletHoldSchema.index({ merchantId: 1, idempotencyKey: 1 }, { unique: true });
// ESR index for Background Hold Sweeper claiming expired holds (database.md §4.1)
// Note: TTL indexes are strictly prohibited on wallet_holds (database.md §4.2)
walletHoldSchema.index({ status: 1, expiresAt: 1 });

export const WalletHoldModel: Model<WalletHoldDocument> =
  (mongoose.models["WalletHold"] as Model<WalletHoldDocument> | undefined) ??
  mongoose.model<WalletHoldDocument>("WalletHold", walletHoldSchema);
