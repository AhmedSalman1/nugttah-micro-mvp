import { Router } from "express";
import { posAuthMiddleware } from "../../platform/auth/pos-auth.middleware.js";
import {
  createMerchantRateLimiter,
  createRewardCheckRateLimiter,
  createRewardRedeemRateLimiter,
  type RateLimiterMiddleware,
} from "../../platform/http/rate-limit.middleware.js";
import { validate } from "../../platform/http/validate.middleware.js";
import { createRewardController } from "./reward.controller.js";
import {
  holdIdParamsSchema,
  placeHoldBodySchema,
  placeHoldHeadersSchema,
  rewardCheckBodySchema,
  rewardRedeemBodySchema,
  walletCheckBodySchema,
} from "./reward.schema.js";
import type { VoucherService } from "./voucher.service.js";
import type { WalletService } from "./wallet.service.js";

export interface CreateWalletLedgerRouterOptions {
  voucherService?: VoucherService;
  walletService?: WalletService;
  merchantRateLimiter?: RateLimiterMiddleware;
  rewardCheckRateLimiter?: RateLimiterMiddleware;
  rewardRedeemRateLimiter?: RateLimiterMiddleware;
}

export function createWalletLedgerRouter(options: CreateWalletLedgerRouterOptions = {}): Router {
  const router = Router();
  const controller = createRewardController({
    voucherSvc: options.voucherService,
    walletSvc: options.walletService,
  });

  const merchantLimiter = options.merchantRateLimiter ?? createMerchantRateLimiter();
  const rewardCheckLimiter = options.rewardCheckRateLimiter ?? createRewardCheckRateLimiter();
  const rewardRedeemLimiter = options.rewardRedeemRateLimiter ?? createRewardRedeemRateLimiter();

  router.post(
    "/reward-check",
    posAuthMiddleware,
    merchantLimiter,
    rewardCheckLimiter,
    validate({ body: rewardCheckBodySchema }),
    controller.checkReward,
  );

  router.post(
    "/reward-redeem",
    posAuthMiddleware,
    merchantLimiter,
    rewardRedeemLimiter,
    validate({ body: rewardRedeemBodySchema }),
    controller.redeemReward,
  );

  router.post(
    "/wallet/check",
    posAuthMiddleware,
    merchantLimiter,
    validate({ body: walletCheckBodySchema }),
    controller.checkWalletBalance,
  );

  router.post(
    "/wallet/holds",
    posAuthMiddleware,
    merchantLimiter,
    validate({ headers: placeHoldHeadersSchema, body: placeHoldBodySchema }),
    controller.placeHold,
  );

  router.post(
    "/wallet/holds/:holdId/confirm",
    posAuthMiddleware,
    merchantLimiter,
    validate({ params: holdIdParamsSchema }),
    controller.confirmHold,
  );

  router.post(
    "/wallet/holds/:holdId/release",
    posAuthMiddleware,
    merchantLimiter,
    validate({ params: holdIdParamsSchema }),
    controller.releaseHold,
  );

  return router;
}
