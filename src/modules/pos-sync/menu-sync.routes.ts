import { Router } from "express";
import { posAuthMiddleware } from "../../platform/auth/pos-auth.middleware.js";
import {
  createMerchantRateLimiter,
  type RateLimiterMiddleware,
} from "../../platform/http/rate-limit.middleware.js";
import { validate } from "../../platform/http/validate.middleware.js";
import { createMenuSyncController } from "./menu-sync.controller.js";
import { branchMenuParamsSchema, menuPushBodySchema } from "./menu-sync.schema.js";
import type { MenuSyncService } from "./menu-sync.service.js";

export interface CreatePosSyncRouterOptions {
  service?: MenuSyncService;
  rateLimiter?: RateLimiterMiddleware;
}

export function createPosSyncRouter(options: CreatePosSyncRouterOptions = {}): Router {
  const router = Router();
  const controller = createMenuSyncController(options.service);
  const rateLimiter = options.rateLimiter ?? createMerchantRateLimiter();

  router.post(
    "/menu-push",
    posAuthMiddleware,
    rateLimiter,
    validate({ body: menuPushBodySchema }),
    controller.pushMenu,
  );

  router.get(
    "/branches/:externalBranchId/menu",
    posAuthMiddleware,
    rateLimiter,
    validate({ params: branchMenuParamsSchema }),
    controller.getBranchMenu,
  );

  return router;
}
