import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from "../../platform/money/minor-units.js";

export interface WalletDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  customerPhone: string;
  currency: SupportedCurrency;
  currentBalanceMinor: number;
  heldBalanceMinor: number;
  createdAt: Date;
  updatedAt: Date;
}

const walletSchema = new Schema<WalletDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    customerPhone: { type: String, required: true, trim: true },
    currency: {
      type: String,
      required: true,
      enum: SUPPORTED_CURRENCIES,
    },
    currentBalanceMinor: {
      type: Number,
      required: true,
      default: 0,
      validate: {
        validator: Number.isInteger,
        message: "currentBalanceMinor must be an integer",
      },
    },
    heldBalanceMinor: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "heldBalanceMinor must be a non-negative integer",
      },
    },
  },
  {
    collection: "wallets",
    timestamps: true,
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// ESR unique index enforcing one closed-loop wallet per customer per merchant (database.md §4.1)
walletSchema.index({ merchantId: 1, customerPhone: 1 }, { unique: true });

export const WalletModel: Model<WalletDocument> =
  (mongoose.models["Wallet"] as Model<WalletDocument> | undefined) ??
  mongoose.model<WalletDocument>("Wallet", walletSchema);
