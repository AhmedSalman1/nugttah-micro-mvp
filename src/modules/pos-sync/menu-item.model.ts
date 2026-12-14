import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from "../../platform/money/minor-units.js";
import { bilingualNameSchema, type BilingualName } from "../../platform/tenant/merchant.model.js";

export interface MenuCategory {
  externalCategoryId: string;
  name: BilingualName;
}

export interface MenuModifierOption {
  externalOptionId: string;
  name: BilingualName;
  priceMinor: number;
  isAvailable: boolean;
}

export interface MenuModifierGroup {
  externalGroupId: string;
  name: BilingualName;
  minSelections: number;
  maxSelections: number;
  options: MenuModifierOption[];
}

export interface MenuItemDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  branchId: Types.ObjectId;
  externalItemId: string;
  category: MenuCategory;
  name: BilingualName;
  priceMinor: number;
  currency: SupportedCurrency;
  modifierGroups: MenuModifierGroup[];
  isAvailable: boolean;
  isDeleted: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const menuCategorySchema = new Schema<MenuCategory>(
  {
    externalCategoryId: { type: String, required: true, trim: true },
    name: { type: bilingualNameSchema, required: true },
  },
  { _id: false },
);

const menuModifierOptionSchema = new Schema<MenuModifierOption>(
  {
    externalOptionId: { type: String, required: true, trim: true },
    name: { type: bilingualNameSchema, required: true },
    priceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "Modifier option priceMinor must be an integer",
      },
    },
    isAvailable: { type: Boolean, required: true, default: true },
  },
  { _id: false },
);

const menuModifierGroupSchema = new Schema<MenuModifierGroup>(
  {
    externalGroupId: { type: String, required: true, trim: true },
    name: { type: bilingualNameSchema, required: true },
    minSelections: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "minSelections must be an integer",
      },
    },
    maxSelections: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "maxSelections must be an integer",
      },
    },
    options: { type: [menuModifierOptionSchema], required: true, default: [] },
  },
  { _id: false },
);

const menuItemSchema = new Schema<MenuItemDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    branchId: { type: Schema.Types.ObjectId, ref: "Branch", required: true },
    externalItemId: { type: String, required: true, trim: true },
    category: { type: menuCategorySchema, required: true },
    name: { type: bilingualNameSchema, required: true },
    priceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "priceMinor must be an integer",
      },
    },
    currency: {
      type: String,
      required: true,
      enum: SUPPORTED_CURRENCIES,
    },
    modifierGroups: { type: [menuModifierGroupSchema], required: true, default: [] },
    isAvailable: { type: Boolean, required: true, default: true },
    isDeleted: { type: Boolean, required: true, default: false },
    deletedAt: { type: Date, default: null },
  },
  {
    collection: "menu_items",
    timestamps: true,
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// ESR unique index for upsert-only bulkWrite key (database.md §4.1)
menuItemSchema.index({ merchantId: 1, branchId: 1, externalItemId: 1 }, { unique: true });
// ESR index for active branch catalog reads (database.md §4.1)
menuItemSchema.index({ merchantId: 1, branchId: 1, isDeleted: 1 });

export const MenuItemModel: Model<MenuItemDocument> =
  (mongoose.models["MenuItem"] as Model<MenuItemDocument> | undefined) ??
  mongoose.model<MenuItemDocument>("MenuItem", menuItemSchema);
