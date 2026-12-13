# A012: Structured Logger Library

- **Status:** Accepted
- **Related ADRs:** [A009](./A009-observability-and-safe-data-correction.md)

## Context
[A009](./A009-observability-and-safe-data-correction.md) mandates structured JSON logging with automatic correlation IDs (`requestId`, `merchantId`, `idempotencyKey`) and secret redaction (`x-pos-token`, `authorization`). We need to select the logging library and HTTP request logging middleware.

## Decision
- **Logger & HTTP Middleware:** Standardize on **Pino 9** + **`pino-http` 10** for all API and background worker logging.
- **Secret Redaction & Correlation:** Configure Pino native `redact` paths to strip `req.headers["x-pos-token"]` and `req.headers.authorization`, and mix in `AsyncLocalStorage` correlation fields (`requestId`, `merchantId`, `idempotencyKey`, `jobId`) automatically on every log record.
- **Local Dev Formatting:** Optionally pipe through `pino-pretty` 13 in local development only while keeping raw JSON output in test and production modes.

## Alternatives Considered
1. **Winston 3 + `morgan` 1:** Widely known and flexible transports, but higher serialization overhead and requires extra boilerplate for structured JSON, secret redaction, and HTTP request correlation.

## Consequences
- **Positive:** Minimal logging latency under high POS webhook throughput; built-in JSON structure and secret redaction; seamless correlation across Express handlers and worker jobs.
- **Negative / Trade-offs:** Raw JSON logs in terminal require `pino-pretty` when humans inspect local dev output.

## Open Questions
None — all open questions resolved (`A012-Q1`: Pino 9 + `pino-http` 10).
