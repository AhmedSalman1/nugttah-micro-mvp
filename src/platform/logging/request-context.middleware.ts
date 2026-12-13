import { randomUUID } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import { logger as defaultLogger, runWithCorrelationContext } from "./logger.js";

function resolveRequestId(req: Request): string {
  const headerValue = req.headers["x-request-id"];
  if (typeof headerValue === "string") {
    const trimmed = headerValue.trim();
    if (trimmed.length > 0 && trimmed.length <= 128) {
      return trimmed;
    }
  }
  return randomUUID();
}

export function createRequestContextMiddleware(
  customLogger: Logger = defaultLogger,
): RequestHandler {
  const httpLogger = pinoHttp({
    logger: customLogger,
    genReqId: (req) => {
      return typeof req.id === "string" ? req.id : randomUUID();
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
  });

  return (req: Request, res: Response, next: NextFunction): void => {
    const requestId = resolveRequestId(req);
    req.id = requestId;
    res.setHeader("x-request-id", requestId);

    const idempotencyHeader = req.headers["idempotency-key"];
    const idempotencyKey =
      typeof idempotencyHeader === "string" && idempotencyHeader.trim().length > 0
        ? idempotencyHeader.trim()
        : undefined;

    runWithCorrelationContext(
      {
        requestId,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      },
      () => {
        httpLogger(req, res, next);
      },
    );
  };
}
