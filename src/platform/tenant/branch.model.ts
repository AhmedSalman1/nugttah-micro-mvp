import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { bilingualNameSchema, type BilingualName } from "./merchant.model.js";

export interface BranchDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  externalBranchId: string;
  name: BilingualName;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const branchSchema = new Schema<BranchDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    externalBranchId: { type: String, required: true, trim: true },
    name: { type: bilingualNameSchema, required: true },
    isActive: { type: Boolean, required: true, default: true },
  },
  {
    collection: "branches",
    timestamps: true,
    versionKey: false,
  },
);

branchSchema.index({ merchantId: 1, externalBranchId: 1 }, { unique: true });

export const BranchModel: Model<BranchDocument> =
  (mongoose.models["Branch"] as Model<BranchDocument> | undefined) ??
  mongoose.model<BranchDocument>("Branch", branchSchema);
