import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from "../../platform/money/minor-units.js";

export const LEDGER_ACCOUNT_TYPES = ["customer_wallet", "merchant_liability"] as const;
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number];

export const LEDGER_ENTRY_TYPES = [
  "cashback_earn",
  "wallet_redeem",
  "reconciliation_adjustment",
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

export interface LedgerEntryDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  transactionGroupId: string;
  accountType: LedgerAccountType;
  customerPhone: string | null;
  type: LedgerEntryType;
  reason: string;
  referenceId: string;
  amountMinor: number;
  balanceAfterMinor: number;
  currency: SupportedCurrency;
  createdAt: Date;
}

const ledgerEntrySchema = new Schema<LedgerEntryDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    transactionGroupId: { type: String, required: true, trim: true },
    accountType: {
      type: String,
      required: true,
      enum: LEDGER_ACCOUNT_TYPES,
    },
    customerPhone: { type: String, trim: true, default: null },
    type: {
      type: String,
      required: true,
      enum: LEDGER_ENTRY_TYPES,
    },
    reason: { type: String, required: true, trim: true },
    referenceId: { type: String, required: true, trim: true },
    amountMinor: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isInteger,
        message: "amountMinor must be an integer",
      },
    },
    balanceAfterMinor: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isInteger,
        message: "balanceAfterMinor must be an integer",
      },
    },
    currency: {
      type: String,
      required: true,
      enum: SUPPORTED_CURRENCIES,
    },
  },
  {
    collection: "ledger_entries",
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// Enforce append-only immutability at ODM layer (A006, A009, database.md §2)
const IMMUTABLE_ERROR_MESSAGE = "ledger_entries is strictly append-only and immutable";
const BLOCKED_MUTATION_HOOKS = [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "findOneAndReplace",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
] as const;

for (const hookName of BLOCKED_MUTATION_HOOKS) {
  ledgerEntrySchema.pre(hookName, function blockLedgerMutation() {
    throw new Error(IMMUTABLE_ERROR_MESSAGE);
  });
}

ledgerEntrySchema.pre("save", function blockExistingLedgerSave() {
  if (!this.isNew) {
    throw new Error(IMMUTABLE_ERROR_MESSAGE);
  }
});

// ESR indexes per database.md §4.1
ledgerEntrySchema.index({ merchantId: 1, customerPhone: 1, createdAt: -1 });
ledgerEntrySchema.index({ merchantId: 1, referenceId: 1, type: 1 });
ledgerEntrySchema.index({ merchantId: 1, accountType: 1, createdAt: -1 });

export const LedgerEntryModel: Model<LedgerEntryDocument> =
  (mongoose.models["LedgerEntry"] as Model<LedgerEntryDocument> | undefined) ??
  mongoose.model<LedgerEntryDocument>("LedgerEntry", ledgerEntrySchema);
