import express, { type Express, type Request, type Response } from "express";
import type { Logger } from "pino";
import { createOrdersRouter, type CreateOrdersRouterOptions } from "./modules/orders/index.js";
import { createPosSyncRouter, type CreatePosSyncRouterOptions } from "./modules/pos-sync/index.js";
import {
  createWalletLedgerRouter,
  type CreateWalletLedgerRouterOptions,
} from "./modules/wallet-ledger/index.js";
import {
  createWiserRouter,
  type CreateWiserRouterOptions,
} from "./modules/wiser-analytics/index.js";
import {
  checkMongoReadiness,
  type MongoReadinessResult,
} from "./platform/database/mongo.client.js";
import { AppError } from "./platform/errors/app-error.js";
import { createErrorHandler } from "./platform/errors/error-handler.middleware.js";
import { sendEnvelope } from "./platform/http/envelope.js";
import { logger as defaultLogger } from "./platform/logging/logger.js";
import { createRequestContextMiddleware } from "./platform/logging/request-context.middleware.js";

export interface CreateAppOptions {
  logger?: Logger;
  checkReadiness?: () => Promise<MongoReadinessResult>;
  posSyncRouterOptions?: CreatePosSyncRouterOptions;
  walletLedgerRouterOptions?: CreateWalletLedgerRouterOptions;
  ordersRouterOptions?: CreateOrdersRouterOptions;
  wiserRouterOptions?: CreateWiserRouterOptions;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const appLogger = options.logger ?? defaultLogger;
  const readinessCheck = options.checkReadiness ?? checkMongoReadiness;

  const app = express();

  app.disable("x-powered-by");
  app.use(createRequestContextMiddleware(appLogger));
  app.use(express.json({ limit: "5mb" }));

  app.get("/health", (_req: Request, res: Response) => {
    sendEnvelope(
      res,
      200,
      {
        en: "Service is healthy",
        ar: "الخدمة تعمل بشكل سليم",
      },
      {
        status: "ok",
        timestamp: new Date().toISOString(),
      },
    );
  });

  app.get("/ready", async (_req: Request, res: Response) => {
    const result = await readinessCheck();
    if (!result.ready) {
      throw AppError.serviceUnavailable({
        en: "Service is not ready",
        ar: "الخدمة غير جاهزة حالياً",
      });
    }

    sendEnvelope(
      res,
      200,
      {
        en: "Service is ready",
        ar: "الخدمة جاهزة لاستقبال الطلبات",
      },
      {
        status: "ready",
        database: result.database,
        replicaSet: result.replicaSet,
        timestamp: new Date().toISOString(),
      },
    );
  });

  app.use("/api/v1/pos", createPosSyncRouter(options.posSyncRouterOptions));
  app.use("/api/v1/pos", createWalletLedgerRouter(options.walletLedgerRouterOptions));
  app.use("/api/v1/pos", createOrdersRouter(options.ordersRouterOptions));
  app.use("/api/v1/partner/wiser", createWiserRouter(options.wiserRouterOptions));

  app.use((_req: Request, _res: Response) => {
    throw AppError.notFound({
      en: "Route not found",
      ar: "المسار غير موجود",
    });
  });

  app.use(createErrorHandler(appLogger));

  return app;
}
