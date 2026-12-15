import { z } from "zod";
import { isValidUtcCalendarDate, MS_PER_UTC_DAY } from "./daily-analytics.model.js";

export const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;
const POSITIVE_INT_STRING_REGEX = /^\d+$/;
export const WISER_MAX_RANGE_DAYS = 366;
export const WISER_DEFAULT_MENU_LIMIT = 10;
export const WISER_MAX_MENU_LIMIT = 50;

const utcDateQueryField = z
  .string()
  .trim()
  .refine(isValidUtcCalendarDate, {
    message: "Date must be a valid UTC calendar date formatted as YYYY-MM-DD",
  });

const optionalBranchIdField = z
  .string()
  .trim()
  .regex(OBJECT_ID_HEX_REGEX, "branchId must be a valid 24-character hex ObjectId")
  .optional();

function refineDateRange(
  data: { startDate: string; endDate: string },
  ctx: z.RefinementCtx,
): void {
  const startMs = new Date(`${data.startDate}T00:00:00.000Z`).getTime();
  const endMs = new Date(`${data.endDate}T00:00:00.000Z`).getTime();

  if (startMs > endMs) {
    ctx.addIssue({
      code: "custom",
      path: ["endDate"],
      message: "endDate must be greater than or equal to startDate",
    });
    return;
  }

  const inclusiveDays = Math.floor((endMs - startMs) / MS_PER_UTC_DAY) + 1;
  if (inclusiveDays > WISER_MAX_RANGE_DAYS) {
    ctx.addIssue({
      code: "custom",
      path: ["endDate"],
      message: `Date range cannot exceed ${WISER_MAX_RANGE_DAYS} inclusive days`,
    });
  }
}

const wiserBaseQueryShape = {
  startDate: utcDateQueryField,
  endDate: utcDateQueryField,
  branchId: optionalBranchIdField,
};

export const wiserBaseQuerySchema = z.object(wiserBaseQueryShape).superRefine(refineDateRange);

const menuLimitField = z.preprocess(
  (value) => {
    if (value === undefined) {
      return WISER_DEFAULT_MENU_LIMIT;
    }
    if (typeof value === "number") {
      return value;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (POSITIVE_INT_STRING_REGEX.test(trimmed)) {
        return Number.parseInt(trimmed, 10);
      }
    }
    return Number.NaN;
  },
  z
    .number()
    .int("limit must be an integer")
    .min(1, "limit must be at least 1")
    .max(WISER_MAX_MENU_LIMIT, `limit cannot exceed ${WISER_MAX_MENU_LIMIT}`),
);

export const wiserMenuEngineeringQuerySchema = z
  .object({
    ...wiserBaseQueryShape,
    limit: menuLimitField,
  })
  .superRefine(refineDateRange);

export type WiserBaseQueryDto = z.infer<typeof wiserBaseQuerySchema>;
export type WiserMenuEngineeringQueryDto = z.infer<typeof wiserMenuEngineeringQuerySchema>;
