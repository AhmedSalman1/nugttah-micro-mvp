import { z } from "zod";

const DEFAULT_DEV_MONGODB_URI =
  "mongodb://localhost:27017/nugttah_dev?replicaSet=rs0&directConnection=true";

const mongoUriSchema = z
  .string()
  .min(1, "MONGODB_URI must not be empty")
  .refine(
    (value) => value.startsWith("mongodb://") || value.startsWith("mongodb+srv://"),
    "MONGODB_URI must start with mongodb:// or mongodb+srv://",
  );

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    MONGODB_URI: mongoUriSchema.optional(),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    OPS_OPERATOR_API_KEY: z.string().min(16).optional(),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
    OUTBOX_LOCK_TIMEOUT_MS: z.coerce.number().int().min(5000).max(600_000).default(60_000),
    OUTBOX_STALE_LOCK_CHECK_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
    HOLD_SWEEPER_INTERVAL_MS: z.coerce.number().int().min(1000).max(600_000).default(30_000),
    HOLD_SWEEPER_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
    WISER_ROLLUP_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(3_600_000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" && !data.MONGODB_URI) {
      ctx.addIssue({
        code: "custom",
        path: ["MONGODB_URI"],
        message: "MONGODB_URI is required in production",
      });
    }
  })
  .transform((data) => ({
    NODE_ENV: data.NODE_ENV,
    PORT: data.PORT,
    MONGODB_URI: data.MONGODB_URI ?? DEFAULT_DEV_MONGODB_URI,
    LOG_LEVEL: data.LOG_LEVEL,
    OPS_OPERATOR_API_KEY: data.OPS_OPERATOR_API_KEY,
    OUTBOX_POLL_INTERVAL_MS: data.OUTBOX_POLL_INTERVAL_MS,
    OUTBOX_LOCK_TIMEOUT_MS: data.OUTBOX_LOCK_TIMEOUT_MS,
    OUTBOX_STALE_LOCK_CHECK_MS: data.OUTBOX_STALE_LOCK_CHECK_MS,
    HOLD_SWEEPER_INTERVAL_MS: data.HOLD_SWEEPER_INTERVAL_MS,
    HOLD_SWEEPER_BATCH_SIZE: data.HOLD_SWEEPER_BATCH_SIZE,
    WISER_ROLLUP_INTERVAL_MS: data.WISER_ROLLUP_INTERVAL_MS,
  }));

export type Env = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return result.data;
}

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
