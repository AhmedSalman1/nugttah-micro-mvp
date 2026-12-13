import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from "../money/minor-units.js";

export interface BilingualName {
  en: string;
  ar: string;
}

export interface MerchantDocument extends Document<Types.ObjectId> {
  name: BilingualName;
  currency: SupportedCurrency;
  cashbackRateBps: number;
  posTokenHash: string;
  previousPosTokenHash?: string;
  previousPosTokenExpiresAt?: Date;
  partnerApiKeyHash?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export const bilingualNameSchema = new Schema<BilingualName>(
  {
    en: { type: String, required: true, trim: true },
    ar: { type: String, required: true, trim: true },
  },
  { _id: false },
);

const merchantSchema = new Schema<MerchantDocument>(
  {
    name: { type: bilingualNameSchema, required: true },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
    },
    cashbackRateBps: {
      type: Number,
      required: true,
      min: 0,
      max: 10_000,
      validate: {
        validator: Number.isInteger,
        message: "cashbackRateBps must be an integer",
      },
    },
    posTokenHash: { type: String, required: true },
    previousPosTokenHash: { type: String, required: false },
    previousPosTokenExpiresAt: { type: Date, required: false },
    partnerApiKeyHash: { type: String, required: false },
    isActive: { type: Boolean, required: true, default: true },
  },
  {
    collection: "merchants",
    timestamps: true,
    versionKey: false,
  },
);

merchantSchema.index({ posTokenHash: 1 }, { unique: true });
merchantSchema.index({ previousPosTokenHash: 1 }, { sparse: true });
merchantSchema.index({ partnerApiKeyHash: 1 }, { unique: true, sparse: true });

export const MerchantModel: Model<MerchantDocument> =
  (mongoose.models["Merchant"] as Model<MerchantDocument> | undefined) ??
  mongoose.model<MerchantDocument>("Merchant", merchantSchema);
