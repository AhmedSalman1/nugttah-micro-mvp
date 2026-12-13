# T002 Implementation Summary

- **Task:** `T002` — Domain-Facing Platform Kernel (Money, Tenant Auth, Phone, Rate Limiting, Outbox & Seed)
- **Branch:** `feat/T002-platform-kernel`
- **Specification:** [`docs/engineering/tasks/T002/task.md`](./task.md)

## Files Created & Modified

### Platform Kernel (`src/platform/`)
- **Currency & Minor Units:**
  - `src/platform/money/minor-units.ts` — Scale-safe decimal ↔ integer minor-unit conversions for `SAR` (2 decimals), `KWD` (3 decimals), and `AED` (2 decimals), `BigInt` floor-divided `calculateCashbackMinor`, and Zod 4 `createCurrencyAmountSchema`.
- **Phone Normalization:**
  - `src/platform/phone/phone.util.ts` — Canonical E.164 normalization (`normalizePhoneE164`) and Zod 4 `e164PhoneSchema`.
- **Tenant Models & Repository:**
  - `src/platform/tenant/merchant.model.ts` — `merchants` Mongoose 8 model with ESR indexes (`posTokenHash` unique, `previousPosTokenHash` sparse, `partnerApiKeyHash` unique+sparse).
  - `src/platform/tenant/branch.model.ts` — `branches` Mongoose 8 model with unique `{ merchantId: 1, externalBranchId: 1 }` index.
  - `src/platform/tenant/tenant.repository.ts` — Active merchant and branch lookup helpers with `ClientSession` support.
- **Authentication Middlewares:**
  - `src/platform/auth/auth.types.ts` — Express `Request` augmentation for `req.merchant` and `req.partner`.
  - `src/platform/auth/token-hash.util.ts` — `sha256Hex` and `timingSafeEqualHex` (`crypto.timingSafeEqual`).
  - `src/platform/auth/pos-auth.middleware.ts` — `x-pos-token` verification with zero-downtime `previousPosTokenHash` grace window, `req.merchant` injection, and `AsyncLocalStorage` `merchantId` binding.
  - `src/platform/auth/partner-auth.middleware.ts` — `Authorization: Bearer <token>` middleware separating `ops_operator` (`OPS_OPERATOR_API_KEY`) and `merchant_partner` (`merchants.partnerApiKeyHash`), plus `requirePartnerRole`.
- **Rate Limiting:**
  - `src/platform/http/rate-limit.middleware.ts` — In-memory sliding-window rate limiter (`createRateLimiter`) with bilingual `429` envelope + `Retry-After`, background bucket pruning, and presets (`createRewardCheckRateLimiter` 5/5s, `createRewardRedeemRateLimiter` 1/5s, `createMerchantRateLimiter`).
- **MongoDB Transactional Outbox:**
  - `src/platform/outbox/outbox.model.ts` — `outbox_jobs` Mongoose 8 model with ESR claim index `{ status: 1, nextRunAt: 1 }`, partial stale-lock index `{ status: 1, lockedAt: 1 }`, and 7-day partial TTL index on `completedAt`.
  - `src/platform/outbox/outbox.repository.ts` — Transactional `enqueue` (capturing `AsyncLocalStorage` correlation context), atomic `claimNextDueJob`, `markCompleted`, `markFailedOrDeadLetter`, and `reclaimStaleLocks`.
  - `src/platform/outbox/outbox.runner.ts` — Polling engine with typed handler registry, exponential backoff + jitter, correlation context restoration (`requestId`, `merchantId`, `branchId`, `idempotencyKey`, `jobId`), stale-lock recovery, and graceful shutdown.
- **Configuration & Worker Entry Point:**
  - `src/platform/config/env.ts` & `.env.example` — Added `OPS_OPERATOR_API_KEY`, `OUTBOX_POLL_INTERVAL_MS`, `OUTBOX_LOCK_TIMEOUT_MS`, `OUTBOX_STALE_LOCK_CHECK_MS`.
  - `src/worker.ts` — Wired `OutboxRunner` startup and graceful shutdown draining in-flight jobs before disconnecting MongoDB.

### Scripts & Tooling
- `scripts/seed.ts` — Idempotent local dev seed script creating sample `SAR` and `KWD` merchants + branches with SHA-256 hashed credentials printed once to stdout.
- `package.json` — Added `"seed": "tsx scripts/seed.ts"`.
- `tsconfig.json` — Included `"scripts/**/*.ts"`.

### Tests (`tests/`)
- `tests/unit/platform/minor-units.test.ts` (5 tests)
- `tests/unit/platform/phone.util.test.ts` (3 tests)
- `tests/unit/platform/token-hash.test.ts` (2 tests)
- `tests/unit/platform/rate-limit.middleware.test.ts` (2 tests)
- `tests/unit/platform/env.test.ts` (updated 4 tests for T002 env fields)
- `tests/integration/auth.integration.test.ts` (2 integration tests covering POS active/grace/expired/inactive auth, Partner vs Operator role separation, log redaction, and `explain("executionStats")` `IXSCAN`)
- `tests/integration/outbox.integration.test.ts` (4 integration tests covering ACID transactional enqueue/rollback, concurrent single-claim, correlation restoration, retry backoff → `dead_letter`, stale-lock recovery, and `explain("executionStats")` `IXSCAN`)

## Automated Checks Executed

| Check | Command | Result |
| :--- | :--- | :--- |
| Formatting | `npm run format:check` | Passed (0 issues) |
| Linting & Boundaries | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Check | `npm run typecheck` | Passed (0 errors) |
| Production Build | `npm run build` | Passed (`dist/` emitted cleanly) |
| Unit & Integration Tests | `npm test` | **13/13 files, 43/43 tests passed, 0 failed, 0 skipped** |
| Local Dev Seed Idempotency | `npm run seed` (executed twice) | Passed cleanly; preserved merchant IDs and stored SHA-256 hashes only |

## Live HTTP Verification

N/A — no public business HTTP endpoints were added or changed in `T002`. `posAuthMiddleware`, `partnerAuthMiddleware`, `requirePartnerRole`, and `createRateLimiter` were verified end-to-end via `Supertest 7` against Express 5 test routers backed by the local MongoDB 8 Replica Set (`rs0`).

## Notable Implementation Details & Deviations

- **Zero unapproved deviations** from `task.md`, `architecture.md`, `database.md`, PRDs, or ADRs.
- In `OutboxRunner.processNextJob`, correlation context fields are explicitly extracted from the Mongoose subdocument (`requestId`, `merchantId`, `branchId`, `idempotencyKey`) rather than object-spread so no Mongoose internal keys leak into `AsyncLocalStorage` or Pino logs.
