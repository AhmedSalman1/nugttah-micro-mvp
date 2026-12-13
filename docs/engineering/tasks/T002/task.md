# T002: Domain-Facing Platform Kernel (Money, Tenant Auth, Phone, Rate Limiting, Outbox & Seed)

## What

Complete the remaining domain-facing utilities in the shared platform kernel (`src/platform/`) that were explicitly deferred from `T001`, wire the MongoDB Transactional Outbox runner into `src/worker.ts`, and add a local development seed script (`scripts/seed.ts`). This establishes every cross-cutting primitive required before building the five domain modules (`pos-sync`, `orders`, `wallet-ledger`, `wiser-analytics`, `reconciliation`).

### Deliverables
- **GCC Currency & Minor-Unit Precision (`src/platform/money/minor-units.ts`):**
  - Supported currencies: `SAR` (exponent `2`, factor `100`), `KWD` (exponent `3`, factor `1000`), `AED` (exponent `2`, factor `100`).
  - Scale-safe string/number decimal → exact integer minor units parser (`toMinorUnits(value, currency)`), rejecting values exceeding the currency's decimal precision (e.g., `10.123` for `SAR` or `10.1234` for `KWD`), `NaN`, `Infinity`, or invalid numeric strings—zero floating-point arithmetic.
  - Exact integer minor units → decimal representation formatter (`fromMinorUnits(minor, currency)` returning exact decimal number and fixed-precision string helpers for POS responses).
  - Cashback calculation helper (`calculateCashbackMinor(netPaidMinor, cashbackRateBps)`) using exact `BigInt` integer arithmetic rounded **down** (`Math.floor` / integer division) to the nearest whole minor unit (`P003` Rule 2).
  - Reusable Zod 4 helper (`createCurrencyAmountSchema(currency)`) for POS request validation.
- **Canonical E.164 Phone Normalization (`src/platform/phone/phone.util.ts`):**
  - Normalizes GCC (`+966`, `+965`, `+971`, etc.) and international phone numbers (stripping whitespace/hyphens/parentheses, converting `00` international prefix to `+`) into canonical E.164 (`+<digits>`, 8–15 digits total) per `P001` Rule 3.
  - Rejects invalid phone numbers with a bilingual `400 Bad Request` validation error or Zod schema helper (`e164PhoneSchema`).
- **Tenant Models & Repository (`src/platform/tenant/`):**
  - `src/platform/tenant/merchant.model.ts` — `merchants` Mongoose 8 schema, TypeScript interface, and ESR indexes matching `database.md` §2 & §4.1:
    - `{ posTokenHash: 1 }` (`unique: true`)
    - `{ previousPosTokenHash: 1 }` (`sparse: true`)
    - `{ partnerApiKeyHash: 1 }` (`unique: true, sparse: true`)
  - `src/platform/tenant/branch.model.ts` — `branches` Mongoose 8 schema, TypeScript interface, and ESR index matching `database.md` §2 & §4.1:
    - `{ merchantId: 1, externalBranchId: 1 }` (`unique: true`)
  - `src/platform/tenant/tenant.repository.ts` — Tenant lookup helpers for auth middlewares and branch resolution (accepting optional `session?: ClientSession`).
- **Separated Auth Middlewares (`src/platform/auth/`):**
  - `src/platform/auth/auth.types.ts` — Express `Request` type augmentation for `req.merchant` and `req.partner`.
  - `src/platform/auth/token-hash.util.ts` — `sha256Hex(raw)` and constant-time comparison `timingSafeEqualHex(a, b)` via `crypto.timingSafeEqual`.
  - `src/platform/auth/pos-auth.middleware.ts` — `posAuthMiddleware`:
    - Reads `x-pos-token` header, hashes it with SHA-256, looks up an active merchant (`isActive: true`) matching `posTokenHash` OR (`previousPosTokenHash` with `previousPosTokenExpiresAt > now`).
    - Verifies hash using `crypto.timingSafeEqual`, injects `req.merchant = { merchantId, name, currency, cashbackRateBps }`, and binds `merchantId` into `AsyncLocalStorage` correlation context (`updateCorrelationContext`).
    - Rejects missing, invalid, expired-grace, or inactive merchant tokens with `401 Unauthorized` in Nugttah's bilingual envelope.
  - `src/platform/auth/partner-auth.middleware.ts` — `partnerAuthMiddleware` & `requirePartnerRole`:
    - Reads `Authorization: Bearer <token>` exclusively (distinct from `x-pos-token`).
    - Resolves `ops_operator` when the bearer token matches `OPS_OPERATOR_API_KEY` (via SHA-256 + `crypto.timingSafeEqual`), injecting `req.partner = { role: "ops_operator" }`.
    - Otherwise hashes the bearer token and resolves `merchant_partner` against `merchants.partnerApiKeyHash` (`isActive: true`), injecting `req.partner = { merchantId, role: "merchant_partner" }` and binding `merchantId` into `AsyncLocalStorage`.
    - `requirePartnerRole(...roles)` enforces role boundaries, returning `401 Unauthorized` on invalid/missing credentials and `403 Forbidden` on insufficient role in the bilingual envelope.
- **In-Memory Sliding-Window Rate Limiter (`src/platform/http/rate-limit.middleware.ts`):**
  - Generic, configurable Express 5 middleware factory (`createRateLimiter({ windowMs, maxRequests, keyGenerator, message? })`) using an in-memory sliding window (`architecture.md` §6, `A007`).
  - Preset factories aligned with `P004` / `A007`:
    - `reward-check` per-voucher limiter (`5` requests / `5000ms` keyed by `merchantId + voucherCode`).
    - `reward-redeem` per-voucher limiter (`1` request / `5000ms` keyed by `merchantId + voucherCode`).
    - Merchant-level abuse protection limiter (`P001` Rule 7).
  - Returns `429 Too Many Requests` in the bilingual `{ statusCode: 429, message: { en, ar }, data: null }` envelope with a `Retry-After` header.
  - Periodic/lazy pruning of expired timestamp buckets (`unref()`'d timer) to prevent unbounded memory growth, plus a `.reset()` method for deterministic testing.
- **MongoDB Transactional Outbox (`src/platform/outbox/`):**
  - `src/platform/outbox/outbox.model.ts` — `outbox_jobs` Mongoose 8 schema with all fields and the 3 indexes specified in `database.md` §4.1:
    - `{ status: 1, nextRunAt: 1 }`
    - `{ status: 1, lockedAt: 1 }` (`partialFilterExpression: { status: "processing" }`)
    - `{ completedAt: 1 }` (`expireAfterSeconds: 604800`, `partialFilterExpression: { status: "completed" }`)
  - `src/platform/outbox/outbox.repository.ts` — `enqueue(input, session?)` (automatically capturing active `AsyncLocalStorage` correlation context), atomic `claimNextDueJob(workerId, now)`, `markCompleted(jobId, now)`, `markFailedOrDeadLetter(jobId, error, nextRunAt)`, and `reclaimStaleLocks(lockTimeoutMs, now)`.
  - `src/platform/outbox/outbox.runner.ts` — Polling loop with typed handler registry (`registerHandler(type, handler)`), exponential backoff + jitter on retry, `AsyncLocalStorage` correlation context restoration (`requestId`, `merchantId`, `branchId`, `idempotencyKey`, `jobId`), periodic stale-lock recovery, and graceful shutdown draining any in-flight job.
  - Wire `OutboxRunner` into `src/worker.ts` (replacing the `T001` heartbeat-only skeleton) and add `OPS_OPERATOR_API_KEY` and worker polling/lock env vars to `src/platform/config/env.ts` and `.env.example`.
- **Local Dev Seed Script (`scripts/seed.ts` + `npm run seed`):**
  - Idempotently seeds 2 sample GCC merchants (e.g., Merchant A in `SAR` with `500` bps cashback, Merchant B in `KWD` with `1000` bps cashback) and their sample branches.
  - Persists **only** SHA-256 hashes in MongoDB and prints the generated/configured plaintext `x-pos-token` and `partnerApiKey` values once to stdout for local development and live HTTP testing (`A010`).

### Explicitly Out of Scope
- Domain modules (`pos-sync`, `orders`, `wallet-ledger`, `wiser-analytics`, `reconciliation`) and their HTTP endpoints.
- Specific outbox job handler implementations (e.g., Wiser rollup calculation, wallet hold sweeper, reconciliation runner) — `T002` provides the generic `OutboxRunner` registry and polling engine; domain modules register their handlers in `T003`–`T007`.
- Redis or external rate-limiting/queue infrastructure (`A007`, `A008`).

---

## Why

Every domain module in the Nugttah Micro-MVP depends on these shared kernel capabilities:
- **Exact GCC Minor-Unit Math** prevents IEEE-754 floating-point drift across `SAR` (2 decimals), `KWD` (3 decimals), and `AED` (2 decimals).
- **Canonical E.164 Phone Normalization** ensures consistent customer identity across POS order ingestion and closed-loop wallet lookups.
- **Separated Auth Middlewares (`x-pos-token` vs Partner/Operator Auth)** enforce strict multi-tenant isolation (`req.merchant.merchantId`), zero-downtime POS token rotation, and separation between POS terminals and Partner/Operator financial APIs.
- **In-Memory Sliding-Window Rate Limiting** protects voucher endpoints (`5/5s` check, `1/5s` redeem) and merchant ingress from brute-force and abuse without adding Redis.
- **MongoDB Transactional Outbox** guarantees at-least-once asynchronous execution inside ACID transactions with crash recovery (`stale-lock`) and DLQ visibility.
- **Local Seed Script** lets developers and subsequent tasks (`T003`–`T007`) run live HTTP verification immediately with hashed credentials.

### Governing Documents
- **PRDs:**
  - [P001 — Merchant Isolation, Bilingual Messaging & Currency Precision](../../../prds/P001-merchant-isolation-and-currency.md)
  - [P003 — POS Order Recording & Loyalty Earning](../../../prds/P003-order-sync-and-loyalty-earn.md) (Rule 2: cashback rounded down to nearest whole minor unit)
  - [P004 — Reward Voucher Redemption & Wallet Hold Lifecycle](../../../prds/P004-reward-redemption-and-wallet-hold.md) (Rule 4: per-voucher rate limits)
- **ADRs:**
  - [A004 — MongoDB Data Modeling & Performance (ESR Indexes)](../../../adrs/A004-mongodb-data-modeling-and-performance.md)
  - [A005 — Modular Monolith Architecture](../../../adrs/A005-architecture-style.md)
  - [A006 — Money Precision, Ledger & Wallet Hold](../../../adrs/A006-money-ledger-and-wallet-hold.md)
  - [A007 — Idempotency, Voucher Rate Limiting & Upsert-Only Menu Sync](../../../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)
  - [A008 — MongoDB Transactional Outbox & Background Worker](../../../adrs/A008-async-outbox-and-background-worker.md)
  - [A009 — Structured Logging & Safe Data Correction](../../../adrs/A009-observability-and-safe-data-correction.md)
  - [A010 — Authentication Boundary (`x-pos-token` vs Partner Auth)](../../../adrs/A010-authentication-boundary.md)
  - [A011 — Test Framework & MongoDB Integration Test Strategy](../../../adrs/A011-test-framework-and-integration-strategy.md)
- **Engineering Docs:** [architecture.md](../../architecture.md), [database.md](../../database.md)

---

## How

### 1. Module & Kernel Boundaries
- All kernel code lives strictly under `src/platform/` (`money/`, `phone/`, `tenant/`, `auth/`, `http/`, `outbox/`, `config/`), plus worker wiring in `src/worker.ts` and local seeding in `scripts/seed.ts`.
- `src/platform/` maintains **zero** imports from `src/modules/*`, enforced by ESLint 9 boundary rules from `T001`.
- Express `Request` type augmentation (`req.merchant`, `req.partner`) is declared in `src/platform/auth/auth.types.ts` so all future controllers receive strict TypeScript types.

### 2. Component Breakdown
- **`src/platform/money/minor-units.ts`:**
  - Currency metadata map: `{ SAR: { decimals: 2, factor: 100 }, KWD: { decimals: 3, factor: 1000 }, AED: { decimals: 2, factor: 100 } }`.
  - String-based decimal splitting (`/^(-)?(\d+)(?:\.(\d+))?$/`) to convert to safe integers (`Number.isSafeInteger` checked); never multiplies floats like `19.99 * 100`.
  - `fromMinorUnits(minor, currency)` uses integer division/modulo + zero-padded fractional string to format exact decimals without float drift.
  - `calculateCashbackMinor(netPaidMinor, cashbackRateBps)` uses `BigInt` intermediate multiplication `(BigInt(netPaidMinor) * BigInt(cashbackRateBps)) / 10000n` (integer floor division) to eliminate overflow and float inaccuracy.
- **`src/platform/phone/phone.util.ts`:**
  - `normalizePhoneE164(raw)`: trims, strips spaces/dashes/parentheses, converts leading `00` to `+`, validates `/^\+[1-9]\d{7,14}$/`.
  - `e164PhoneSchema`: Zod 4 transform/refinement schema for reuse in `orders` and `wallet-ledger`.
- **`src/platform/tenant/` (`merchant.model.ts`, `branch.model.ts`, `tenant.repository.ts`):**
  - `merchant.model.ts`: Mongoose 8 schema matching `database.md` §2 & §4.1 (`name: { en, ar }`, `currency`, `cashbackRateBps`, `posTokenHash`, `previousPosTokenHash`, `previousPosTokenExpiresAt`, `partnerApiKeyHash`, `isActive`).
  - `branch.model.ts`: Mongoose 8 schema matching `database.md` §2 & §4.1 (`merchantId`, `externalBranchId`, `name: { en, ar }`, `isActive`).
  - `tenant.repository.ts`: `findActiveMerchantByPosTokenHash`, `findActiveMerchantByPartnerApiKeyHash`, `findActiveBranchByExternalId`.
- **`src/platform/auth/` (`auth.types.ts`, `token-hash.util.ts`, `pos-auth.middleware.ts`, `partner-auth.middleware.ts`):**
  - `token-hash.util.ts`: `sha256Hex(raw)` + `timingSafeEqualHex(a, b)` comparing equal-length buffers via `crypto.timingSafeEqual`.
  - `pos-auth.middleware.ts`: Looks up active merchant by hashed `x-pos-token` (checking active `posTokenHash` first, then `previousPosTokenHash` when `previousPosTokenExpiresAt > now`), verifies constant-time equality, attaches `req.merchant`, and calls `updateCorrelationContext({ merchantId })`.
  - `partner-auth.middleware.ts`: Parses `Authorization: Bearer <token>`. If `OPS_OPERATOR_API_KEY` is configured and its SHA-256 hash matches in constant time, sets `req.partner = { role: "ops_operator" }`. Otherwise looks up active merchant by `partnerApiKeyHash`, verifies constant-time equality, sets `req.partner = { merchantId, role: "merchant_partner" }`, and calls `updateCorrelationContext({ merchantId })`. Exports `requirePartnerRole(...roles)` returning `403 Forbidden` when role does not match.
- **`src/platform/http/rate-limit.middleware.ts`:**
  - In-memory `Map<string, number[]>` storing request timestamps within `[now - windowMs, now]`.
  - Prunes timestamps older than `now - windowMs` on each request, plus periodic sweep of idle keys (`unref()`'d timer so it never blocks process exit).
  - When `timestamps.length >= maxRequests`, computes `Retry-After` in seconds (`Math.ceil((oldest + windowMs - now) / 1000)`), sets header, and throws `TooManyRequestsError` (`429`).
- **`src/platform/outbox/` (`outbox.model.ts`, `outbox.repository.ts`, `outbox.runner.ts`):**
  - `outbox.model.ts`: `OutboxJobModel` (`outbox_jobs`) with `status: "pending" | "processing" | "completed" | "dead_letter"`, `attempts`, `maxAttempts` (default `5`), `nextRunAt`, `lockedAt`, `workerId`, `lastError`, `correlationContext`, `completedAt`, and the 3 ESR/partial/TTL indexes from `database.md` §4.1.
  - `outbox.repository.ts`:
    - `enqueue`: creates a `pending` document inside the caller's `session?: ClientSession`, automatically snapshotting `getCorrelationContext()` if not explicitly passed.
    - `claimNextDueJob`: atomic `findOneAndUpdate({ status: "pending", nextRunAt: { $lte: now } }, { $set: { status: "processing", lockedAt: now, workerId } }, { sort: { nextRunAt: 1 }, new: true })`.
    - `markCompleted`: sets `status: "completed"`, `completedAt: now`, unsets `lockedAt`/`workerId`.
    - `markFailedOrDeadLetter`: increments `attempts`; if `attempts >= maxAttempts`, transitions to `status: "dead_letter"` with `lastError` preserved; otherwise sets `status: "pending"`, `nextRunAt: now + backoffMs`, `lastError`, unsets `lockedAt`/`workerId`.
    - `reclaimStaleLocks`: `updateMany({ status: "processing", lockedAt: { $lte: cutoff } }, { $set: { status: "pending", nextRunAt: now }, $unset: { lockedAt: 1, workerId: 1 } })`.
  - `outbox.runner.ts`:
    - `start()` begins polling loop (`OUTBOX_POLL_INTERVAL_MS`, default `1000ms`) and stale-lock recovery loop (`OUTBOX_STALE_LOCK_CHECK_MS`, default `30_000ms`, `OUTBOX_LOCK_TIMEOUT_MS`, default `60_000ms`).
    - Executes each claimed job inside `runWithCorrelationContext({ ...job.correlationContext, jobId: job._id.toString() }, ...)` so every Pino log line carries full traceability.
    - `stop()` signals loop termination and awaits completion of any currently executing job before disconnecting MongoDB in `src/worker.ts`.
- **`scripts/seed.ts`:**
  - Connects via `connectMongo`, syncs tenant indexes, idempotently upserts 2 sample merchants (`SAR` + `KWD`) and their branches with SHA-256 hashed tokens, prints the plaintext tokens once to stdout, and disconnects cleanly.

### 3. Test Plan (`Vitest 3` + `Supertest 7` + `explain("executionStats")`)
- **Unit Tests:**
  - `minor-units.test.ts`: SAR/KWD/AED exact conversions, edge cases (`0.1 + 0.2`, `19.99`, `0.001` KWD, large values), precision rejection (`10.123` SAR, `10.1234` KWD, negative/NaN), and `calculateCashbackMinor` floor rounding.
  - `phone.util.test.ts`: GCC (`+966`, `+965`, `+971`) and international E.164 normalization, `00`-prefix conversion, formatting cleanup, and invalid format rejection.
  - `token-hash.test.ts`: SHA-256 hashing determinism and constant-time equality checks.
  - `rate-limit.middleware.test.ts`: sliding window allows up to `maxRequests`, rejects `(maxRequests + 1)` with `429` bilingual envelope + `Retry-After`, allows again after window slides; isolates keys across merchants/vouchers.
- **Integration Tests (against MongoDB 8 Replica Set `rs0`):**
  - `pos-auth.integration.test.ts`: valid active token (`200` + `req.merchant` + `merchantId` in logs), valid grace-window `previousPosTokenHash` (`200`), expired grace-window token (`401`), inactive merchant (`401`), missing/invalid token (`401` bilingual envelope), and `explain("executionStats")` asserting `IXSCAN` on `merchants.posTokenHash`.
  - `partner-auth.integration.test.ts`: `merchant_partner` token succeeds on partner route (`200`), rejected on `ops_operator`-only route (`403`), `ops_operator` succeeds via `OPS_OPERATOR_API_KEY` (`200`), POS `x-pos-token` rejected on partner route (`401`).
  - `outbox.integration.test.ts`:
    - Transactional `enqueue` inside `withTransactionRetry` commits atomically (and rolls back when transaction aborts).
    - Concurrent `claimNextDueJob` calls from two simulated workers claim a job **at most once** (zero double-processing).
    - Failed job retries with backoff and transitions to `dead_letter` after `maxAttempts` with `lastError` preserved.
    - Stale-lock recovery reclaims a simulated crashed `processing` job and completes it.
    - `explain("executionStats")` verifying `IXSCAN` on `outbox_jobs` `{ status: 1, nextRunAt: 1 }` and `{ status: 1, lockedAt: 1 }`.
- **Zero skipped tests.**

---

## API

N/A — no public business HTTP endpoints are added or changed in `T002`. (`posAuthMiddleware`, `partnerAuthMiddleware`, `requirePartnerRole`, and `createRateLimiter` are verified via isolated Express test routers in `Supertest 7` integration tests and will be mounted on domain routes in `T003`–`T007`.)

---

## Acceptance Criteria

- **AC1:** `toMinorUnits`, `fromMinorUnits`, and `calculateCashbackMinor` handle `SAR` (2 decimals), `KWD` (3 decimals), and `AED` (2 decimals) with zero floating-point drift, reject over-precision inputs, and floor cashback calculations.
- **AC2:** `normalizePhoneE164` and `e164PhoneSchema` normalize valid GCC and international phone numbers to canonical E.164 and reject invalid numbers cleanly.
- **AC3:** `merchants` and `branches` Mongoose 8 models in `src/platform/tenant/` match `database.md` §2 & §4.1 (`autoIndex: false` in production) and `explain("executionStats")` confirms `IXSCAN` on token lookup.
- **AC4:** `posAuthMiddleware` authenticates via SHA-256 + `crypto.timingSafeEqual`, supports zero-downtime `previousPosTokenHash` grace-window rotation, injects `req.merchant`, updates `AsyncLocalStorage`, and returns `401` in Nugttah's bilingual envelope on failure.
- **AC5:** `partnerAuthMiddleware` strictly separates Partner/Operator access (`Authorization: Bearer <token>`) from `x-pos-token`, resolves `ops_operator` via `OPS_OPERATOR_API_KEY` and `merchant_partner` via `merchants.partnerApiKeyHash`, enforces `requirePartnerRole` (`401`/`403` bilingual envelope), and never leaks tokens in Pino logs.
- **AC6:** `createRateLimiter` enforces in-memory sliding-window limits (including `5/5s` and `1/5s` per-voucher presets), returns `429` in the bilingual envelope with `Retry-After`, and isolates buckets across keys.
- **AC7:** `outbox_jobs` model, repository, and `OutboxRunner` support atomic transactional `enqueue`, concurrent-safe single-claim (`findOneAndUpdate`), exponential backoff retry, `dead_letter` transition, stale-lock recovery, correlation context restoration, and graceful shutdown in `src/worker.ts`, with `explain("executionStats")` confirming `IXSCAN`.
- **AC8:** `npm run seed` (`scripts/seed.ts`) idempotently seeds sample GCC merchants/branches storing only SHA-256 hashes and printing plaintext credentials once.
- **AC9:** `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build`, and `npm test` all pass with **0 errors and 0 skipped tests**.

---

## Open Questions

None.
