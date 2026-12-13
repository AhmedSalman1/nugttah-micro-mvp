import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError } from "../errors/app-error.js";
import type { BilingualMessage } from "./envelope.js";

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyGenerator: (req: Request) => string;
  message?: BilingualMessage;
  now?: () => number;
  cleanupIntervalMs?: number;
}

export interface RateLimiterMiddleware extends RequestHandler {
  reset(): void;
  dispose(): void;
}

const DEFAULT_RATE_LIMIT_MESSAGE: BilingualMessage = {
  en: "Too many requests, please try again later",
  ar: "تم تجاوز الحد المسموح من الطلبات، يرجى المحاولة لاحقاً",
};

/**
 * In-memory sliding-window rate limiter middleware (A007, architecture.md §6).
 * Isolated behind this factory so a distributed store can be swapped in post-MVP
 * without modifying route or domain code.
 */
export function createRateLimiter(options: RateLimitOptions): RateLimiterMiddleware {
  const {
    windowMs,
    maxRequests,
    keyGenerator,
    message = DEFAULT_RATE_LIMIT_MESSAGE,
    now = () => Date.now(),
    cleanupIntervalMs = Math.max(windowMs * 2, 60_000),
  } = options;

  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error("windowMs must be a positive number");
  }
  if (!Number.isInteger(maxRequests) || maxRequests <= 0) {
    throw new Error("maxRequests must be a positive integer");
  }

  const buckets = new Map<string, number[]>();

  const pruneAll = (): void => {
    const cutoff = now() - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const remaining = timestamps.filter((ts) => ts > cutoff);
      if (remaining.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, remaining);
      }
    }
  };

  const cleanupTimer = setInterval(pruneAll, cleanupIntervalMs);
  cleanupTimer.unref();

  const middleware: RateLimiterMiddleware = Object.assign(
    (req: Request, res: Response, next: NextFunction): void => {
      const key = keyGenerator(req);
      const currentTime = now();
      const cutoff = currentTime - windowMs;

      const existing = buckets.get(key) ?? [];
      const active = existing.filter((ts) => ts > cutoff);

      if (active.length >= maxRequests) {
        const oldest = active[0] ?? currentTime;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - currentTime) / 1000));
        buckets.set(key, active);
        res.setHeader("Retry-After", String(retryAfterSeconds));
        throw AppError.tooManyRequests(message);
      }

      active.push(currentTime);
      buckets.set(key, active);
      next();
    },
    {
      reset(): void {
        buckets.clear();
      },
      dispose(): void {
        clearInterval(cleanupTimer);
        buckets.clear();
      },
    },
  );

  return middleware;
}

export function extractVoucherCodeFromRequest(req: Request): string {
  const body = req.body as Record<string, unknown> | undefined;
  const rawBodyCode = body?.["code"] ?? body?.["voucherCode"];
  if (typeof rawBodyCode === "string" && rawBodyCode.trim().length > 0) {
    return rawBodyCode.trim();
  }
  const paramCode = req.params["code"];
  if (typeof paramCode === "string" && paramCode.trim().length > 0) {
    return paramCode.trim();
  }
  const queryCode = req.query["code"];
  if (typeof queryCode === "string" && queryCode.trim().length > 0) {
    return queryCode.trim();
  }
  return "unknown";
}

/**
 * Per-voucher reward-check limiter: 5 requests / 5 seconds (P004 Rule 4, A007).
 */
export function createRewardCheckRateLimiter(now?: () => number): RateLimiterMiddleware {
  return createRateLimiter({
    windowMs: 5000,
    maxRequests: 5,
    now,
    keyGenerator: (req) => {
      const merchantId = req.merchant?.merchantId ?? "anon";
      const code = extractVoucherCodeFromRequest(req);
      return `reward-check:${merchantId}:${code}`;
    },
  });
}

/**
 * Per-voucher reward-redeem limiter: 1 request / 5 seconds (P004 Rule 4, A007).
 */
export function createRewardRedeemRateLimiter(now?: () => number): RateLimiterMiddleware {
  return createRateLimiter({
    windowMs: 5000,
    maxRequests: 1,
    now,
    keyGenerator: (req) => {
      const merchantId = req.merchant?.merchantId ?? "anon";
      const code = extractVoucherCodeFromRequest(req);
      return `reward-redeem:${merchantId}:${code}`;
    },
  });
}

/**
 * Merchant-level abuse protection limiter (P001 Rule 7).
 */
export function createMerchantRateLimiter(
  maxRequests = 120,
  windowMs = 60_000,
  now?: () => number,
): RateLimiterMiddleware {
  return createRateLimiter({
    windowMs,
    maxRequests,
    now,
    keyGenerator: (req) => {
      const merchantId = req.merchant?.merchantId ?? req.partner?.merchantId ?? req.ip ?? "anon";
      return `merchant:${merchantId}`;
    },
  });
}
