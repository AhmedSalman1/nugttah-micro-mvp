import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/app-error.js";
import { updateCorrelationContext } from "../logging/logger.js";
import { tenantRepository } from "../tenant/tenant.repository.js";
import "./auth.types.js";
import { sha256Hex, timingSafeEqualHex } from "./token-hash.util.js";

const UNAUTHORIZED_POS_MESSAGE = {
  en: "Invalid or missing POS authentication token",
  ar: "رمز مصادقة نقطة البيع مفقود أو غير صالح",
};

export async function posAuthMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const rawTokenHeader = req.headers["x-pos-token"];
  const rawToken =
    typeof rawTokenHeader === "string"
      ? rawTokenHeader.trim()
      : Array.isArray(rawTokenHeader)
        ? (rawTokenHeader[0]?.trim() ?? "")
        : "";

  if (!rawToken) {
    throw AppError.unauthorized(UNAUTHORIZED_POS_MESSAGE);
  }

  const candidateHash = sha256Hex(rawToken);
  const now = new Date();
  const merchant = await tenantRepository.findActiveMerchantByPosTokenHash(candidateHash, now);

  if (!merchant) {
    throw AppError.unauthorized(UNAUTHORIZED_POS_MESSAGE);
  }

  const matchesActive = timingSafeEqualHex(candidateHash, merchant.posTokenHash);
  const matchesGrace =
    typeof merchant.previousPosTokenHash === "string" &&
    merchant.previousPosTokenExpiresAt instanceof Date &&
    merchant.previousPosTokenExpiresAt.getTime() > now.getTime() &&
    timingSafeEqualHex(candidateHash, merchant.previousPosTokenHash);

  if (!matchesActive && !matchesGrace) {
    throw AppError.unauthorized(UNAUTHORIZED_POS_MESSAGE);
  }

  const merchantId = merchant._id.toString();
  req.merchant = {
    merchantId,
    name: { en: merchant.name.en, ar: merchant.name.ar },
    currency: merchant.currency,
    cashbackRateBps: merchant.cashbackRateBps,
  };

  updateCorrelationContext({ merchantId });
  next();
}
