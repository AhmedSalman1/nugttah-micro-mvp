import type { NextFunction, Request, RequestHandler, Response } from "express";
import { getEnv } from "../config/env.js";
import { AppError } from "../errors/app-error.js";
import { updateCorrelationContext } from "../logging/logger.js";
import { tenantRepository } from "../tenant/tenant.repository.js";
import type { PartnerRole } from "./auth.types.js";
import { sha256Hex, timingSafeEqualHex } from "./token-hash.util.js";

const UNAUTHORIZED_PARTNER_MESSAGE = {
  en: "Invalid or missing partner authorization token",
  ar: "رمز مصادقة الشريك مفقود أو غير صالح",
};

const FORBIDDEN_PARTNER_MESSAGE = {
  en: "Insufficient permissions for this operation",
  ar: "ليست لديك الصلاحية الكافية لتنفيذ هذه العملية",
};

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== "string") {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

export async function partnerAuthMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    throw AppError.unauthorized(UNAUTHORIZED_PARTNER_MESSAGE);
  }

  const candidateHash = sha256Hex(rawToken);
  const env = getEnv();

  if (env.OPS_OPERATOR_API_KEY) {
    const operatorHash = sha256Hex(env.OPS_OPERATOR_API_KEY);
    if (timingSafeEqualHex(candidateHash, operatorHash)) {
      req.partner = { role: "ops_operator" };
      next();
      return;
    }
  }

  const merchant = await tenantRepository.findActiveMerchantByPartnerApiKeyHash(candidateHash);
  if (
    !merchant ||
    typeof merchant.partnerApiKeyHash !== "string" ||
    !timingSafeEqualHex(candidateHash, merchant.partnerApiKeyHash)
  ) {
    throw AppError.unauthorized(UNAUTHORIZED_PARTNER_MESSAGE);
  }

  const merchantId = merchant._id.toString();
  req.partner = {
    role: "merchant_partner",
    merchantId,
    currency: merchant.currency,
  };

  updateCorrelationContext({ merchantId });
  next();
}

export function requirePartnerRole(...allowedRoles: PartnerRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.partner) {
      throw AppError.unauthorized(UNAUTHORIZED_PARTNER_MESSAGE);
    }
    if (!allowedRoles.includes(req.partner.role)) {
      throw AppError.forbidden(FORBIDDEN_PARTNER_MESSAGE);
    }
    next();
  };
}
