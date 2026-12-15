import { Router } from "express";
import {
  partnerAuthMiddleware,
  requirePartnerRole,
} from "../../platform/auth/partner-auth.middleware.js";
import {
  createMerchantRateLimiter,
  type RateLimiterMiddleware,
} from "../../platform/http/rate-limit.middleware.js";
import { validate } from "../../platform/http/validate.middleware.js";
import { createWiserController } from "./wiser.controller.js";
import { wiserBaseQuerySchema, wiserMenuEngineeringQuerySchema } from "./wiser.schema.js";
import type { WiserService } from "./wiser.service.js";

export interface CreateWiserRouterOptions {
  wiserService?: WiserService;
  merchantRateLimiter?: RateLimiterMiddleware;
}

export function createWiserRouter(options: CreateWiserRouterOptions = {}): Router {
  const router = Router();
  const controller = createWiserController({
    wiserSvc: options.wiserService,
  });

  const merchantLimiter = options.merchantRateLimiter ?? createMerchantRateLimiter();

  router.get(
    "/business-health",
    partnerAuthMiddleware,
    requirePartnerRole("merchant_partner"),
    merchantLimiter,
    validate({ query: wiserBaseQuerySchema }),
    controller.getBusinessHealth,
  );

  router.get(
    "/menu-engineering",
    partnerAuthMiddleware,
    requirePartnerRole("merchant_partner"),
    merchantLimiter,
    validate({ query: wiserMenuEngineeringQuerySchema }),
    controller.getMenuEngineering,
  );

  router.get(
    "/loyalty-roi",
    partnerAuthMiddleware,
    requirePartnerRole("merchant_partner"),
    merchantLimiter,
    validate({ query: wiserBaseQuerySchema }),
    controller.getLoyaltyRoi,
  );

  return router;
}
