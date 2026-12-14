import { Router } from "express";
import { posAuthMiddleware } from "../../platform/auth/pos-auth.middleware.js";
import {
  createMerchantRateLimiter,
  type RateLimiterMiddleware,
} from "../../platform/http/rate-limit.middleware.js";
import { validate } from "../../platform/http/validate.middleware.js";
import { createOrderController } from "./order.controller.js";
import { orderCreateBodySchema } from "./order.schema.js";
import type { OrderService } from "./order.service.js";

export interface CreateOrdersRouterOptions {
  orderService?: OrderService;
  merchantRateLimiter?: RateLimiterMiddleware;
}

export function createOrdersRouter(options: CreateOrdersRouterOptions = {}): Router {
  const router = Router();
  const controller = createOrderController({
    orderSvc: options.orderService,
  });

  const merchantLimiter = options.merchantRateLimiter ?? createMerchantRateLimiter();

  router.post(
    "/order-create",
    posAuthMiddleware,
    merchantLimiter,
    validate({ body: orderCreateBodySchema }),
    controller.createOrder,
  );

  return router;
}
