import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";

export interface RejectedMenuItemAudit {
  index: number;
  externalItemId?: string;
  reason: string;
}

export interface MenuSyncAuditDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  branchId: Types.ObjectId;
  requestId: string;
  createdCount: number;
  updatedCount: number;
  softDeletedCount: number;
  rejectedCount: number;
  rejectedItems: RejectedMenuItemAudit[];
  completedAt: Date;
}

const rejectedMenuItemSchema = new Schema<RejectedMenuItemAudit>(
  {
    index: { type: Number, required: true, min: 0 },
    externalItemId: { type: String, required: false, trim: true },
    reason: { type: String, required: true },
  },
  { _id: false },
);

const menuSyncAuditSchema = new Schema<MenuSyncAuditDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    branchId: { type: Schema.Types.ObjectId, ref: "Branch", required: true },
    requestId: { type: String, required: true, trim: true },
    createdCount: { type: Number, required: true, min: 0 },
    updatedCount: { type: Number, required: true, min: 0 },
    softDeletedCount: { type: Number, required: true, min: 0 },
    rejectedCount: { type: Number, required: true, min: 0 },
    rejectedItems: { type: [rejectedMenuItemSchema], required: true, default: [] },
    completedAt: { type: Date, required: true },
  },
  {
    collection: "menu_sync_audits",
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// ESR index for audit history lookup per branch (database.md §4.1)
menuSyncAuditSchema.index({ merchantId: 1, branchId: 1, completedAt: -1 });

export const MenuSyncAuditModel: Model<MenuSyncAuditDocument> =
  (mongoose.models["MenuSyncAudit"] as Model<MenuSyncAuditDocument> | undefined) ??
  mongoose.model<MenuSyncAuditDocument>("MenuSyncAudit", menuSyncAuditSchema);
