import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";

export const UTC_DATE_STRING_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const MS_PER_UTC_DAY = 86_400_000;

export function isValidUtcCalendarDate(dateUtc: string): boolean {
  if (!UTC_DATE_STRING_REGEX.test(dateUtc)) {
    return false;
  }
  const parsed = new Date(`${dateUtc}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}` === dateUtc;
}

export interface DailyItemStat {
  externalItemId: string;
  name: {
    en: string;
    ar: string;
  };
  unitsSold: number;
  grossRevenueMinor: number;
}

export interface DailyAnalyticsDocument extends Document<Types.ObjectId> {
  merchantId: Types.ObjectId;
  branchId: Types.ObjectId | null;
  dateUtc: string;
  orderCount: number;
  grossSalesMinor: number;
  netPaidMinor: number;
  uniqueCustomersCount: number;
  repeatCustomersCount: number;
  cashbackIssuedMinor: number;
  cashbackRedeemedMinor: number;
  itemStats: DailyItemStat[];
  computedAt: Date;
}

function isNonNegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

const dailyItemStatSchema = new Schema<DailyItemStat>(
  {
    externalItemId: { type: String, required: true, trim: true },
    name: {
      en: { type: String, required: true, trim: true },
      ar: { type: String, required: true, trim: true },
    },
    unitsSold: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "unitsSold must be a non-negative integer",
      },
    },
    grossRevenueMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "grossRevenueMinor must be a non-negative integer",
      },
    },
  },
  { _id: false },
);

const dailyAnalyticsSchema = new Schema<DailyAnalyticsDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: "Merchant", required: true },
    branchId: { type: Schema.Types.ObjectId, ref: "Branch", default: null },
    dateUtc: {
      type: String,
      required: true,
      trim: true,
      match: [UTC_DATE_STRING_REGEX, "dateUtc must be formatted as YYYY-MM-DD"],
    },
    orderCount: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "orderCount must be a non-negative integer",
      },
    },
    grossSalesMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "grossSalesMinor must be a non-negative integer",
      },
    },
    netPaidMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "netPaidMinor must be a non-negative integer",
      },
    },
    uniqueCustomersCount: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "uniqueCustomersCount must be a non-negative integer",
      },
    },
    repeatCustomersCount: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "repeatCustomersCount must be a non-negative integer",
      },
    },
    cashbackIssuedMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "cashbackIssuedMinor must be a non-negative integer",
      },
    },
    cashbackRedeemedMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: isNonNegativeInteger,
        message: "cashbackRedeemedMinor must be a non-negative integer",
      },
    },
    itemStats: {
      type: [dailyItemStatSchema],
      required: true,
      default: [],
    },
    computedAt: { type: Date, required: true },
  },
  {
    collection: "daily_analytics",
    timestamps: false,
    versionKey: false,
    autoIndex: process.env["NODE_ENV"] !== "production",
  },
);

// ESR unique index for idempotent daily rollup upserts and date-range reads (database.md §4.1)
dailyAnalyticsSchema.index({ merchantId: 1, dateUtc: 1, branchId: 1 }, { unique: true });
// Note: No TTL index on daily_analytics (database.md §4.1 / T006 §3)

export const DailyAnalyticsModel: Model<DailyAnalyticsDocument> =
  (mongoose.models["DailyAnalytics"] as Model<DailyAnalyticsDocument> | undefined) ??
  mongoose.model<DailyAnalyticsDocument>("DailyAnalytics", dailyAnalyticsSchema);
