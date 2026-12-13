import type { ErrorRequestHandler, NextFunction, Request, Response } from "express";
import type { Logger } from "pino";
import { ZodError } from "zod";
import { sendEnvelope } from "../http/envelope.js";
import { logger as defaultLogger } from "../logging/logger.js";
import { AppError } from "./app-error.js";

function isMongoDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const candidate = err as { code?: unknown; cause?: { code?: unknown } };
  return candidate.code === 11000 || candidate.cause?.code === 11000;
}

function isMalformedJsonError(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const candidate = err as SyntaxError & { status?: unknown; type?: unknown };
  return candidate.status === 400 || candidate.type === "entity.parse.failed";
}

function isPayloadTooLargeError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const candidate = err as { status?: unknown; type?: unknown };
  return candidate.status === 413 || candidate.type === "entity.too.large";
}

export function createErrorHandler(customLogger: Logger = defaultLogger): ErrorRequestHandler {
  return (err: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      next(err);
      return;
    }

    if (err instanceof AppError) {
      if (!err.isOperational || err.statusCode >= 500) {
        customLogger.error({ err, statusCode: err.statusCode }, err.message);
      } else {
        customLogger.warn({ statusCode: err.statusCode }, err.message);
      }
      sendEnvelope(res, err.statusCode, err.bilingualMessage, err.data);
      return;
    }

    if (err instanceof ZodError) {
      const issues = err.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        code: issue.code,
        message: issue.message,
      }));
      customLogger.warn({ issues }, "Request validation failed");
      sendEnvelope(
        res,
        400,
        {
          en: "Validation failed",
          ar: "فشل التحقق من صحة البيانات",
        },
        { issues },
      );
      return;
    }

    if (isPayloadTooLargeError(err)) {
      customLogger.warn({ err }, "Request payload too large");
      sendEnvelope(
        res,
        413,
        {
          en: "Request payload is too large",
          ar: "حجم الطلب يتجاوز الحد المسموح",
        },
        null,
      );
      return;
    }

    if (isMalformedJsonError(err)) {
      customLogger.warn({ err }, "Malformed JSON payload");
      sendEnvelope(
        res,
        400,
        {
          en: "Malformed JSON payload",
          ar: "صيغة JSON غير صالحة",
        },
        null,
      );
      return;
    }

    if (isMongoDuplicateKeyError(err)) {
      customLogger.warn({ err }, "Duplicate key conflict");
      sendEnvelope(
        res,
        409,
        {
          en: "Duplicate resource conflict",
          ar: "تعارض بسبب تكرار البيانات",
        },
        null,
      );
      return;
    }

    customLogger.error({ err }, "Unhandled application error");
    sendEnvelope(
      res,
      500,
      {
        en: "Internal server error",
        ar: "حدث خطأ داخلي في الخادم",
      },
      null,
    );
  };
}

export const errorHandler: ErrorRequestHandler = createErrorHandler();
