import { AsyncLocalStorage } from "node:async_hooks";
import pino, { type DestinationStream, type Logger, type LoggerOptions } from "pino";

export interface CorrelationContext {
  requestId?: string;
  merchantId?: string;
  branchId?: string;
  idempotencyKey?: string;
  jobId?: string;
}

export const requestContextStorage = new AsyncLocalStorage<CorrelationContext>();

export function getCorrelationContext(): CorrelationContext | undefined {
  return requestContextStorage.getStore();
}

export function runWithCorrelationContext<T>(context: CorrelationContext, fn: () => T): T {
  return requestContextStorage.run(context, fn);
}

export function updateCorrelationContext(partial: Partial<CorrelationContext>): void {
  const store = requestContextStorage.getStore();
  if (!store) {
    return;
  }
  Object.assign(store, partial);
}

export const REDACTED_PATHS: string[] = [
  'req.headers["x-pos-token"]',
  "req.headers.authorization",
  'headers["x-pos-token"]',
  "headers.authorization",
  "*.password",
  "*.posToken",
  "*.partnerApiKey",
];

export interface CreateLoggerOptions {
  level?: string;
  pretty?: boolean;
  destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const level = options.level ?? process.env["LOG_LEVEL"] ?? "info";
  const usePretty =
    options.pretty ??
    (options.destination === undefined && process.env["NODE_ENV"] === "development");

  const loggerOptions: LoggerOptions = {
    level,
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: REDACTED_PATHS,
      censor: "[REDACTED]",
    },
    mixin() {
      const ctx = requestContextStorage.getStore();
      if (!ctx) {
        return {};
      }
      const fields: Record<string, string> = {};
      if (ctx.requestId) fields["requestId"] = ctx.requestId;
      if (ctx.merchantId) fields["merchantId"] = ctx.merchantId;
      if (ctx.branchId) fields["branchId"] = ctx.branchId;
      if (ctx.idempotencyKey) fields["idempotencyKey"] = ctx.idempotencyKey;
      if (ctx.jobId) fields["jobId"] = ctx.jobId;
      return fields;
    },
  };

  if (options.destination) {
    return pino(loggerOptions, options.destination);
  }

  if (usePretty) {
    loggerOptions.transport = {
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "SYS:standard",
      },
    };
  }

  return pino(loggerOptions);
}

export const logger: Logger = createLogger();
