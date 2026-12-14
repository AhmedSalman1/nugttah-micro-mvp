# T005 Code Review

- **Task:** `T005` — POS Order Sync & Loyalty Cashback Earn (`orders`)
- **Branch:** `feat/T005-orders-cashback-earn`
- **Specification:** [`docs/engineering/tasks/T005/task.md`](./task.md)
- **Implementation Summary:** [`docs/engineering/tasks/T005/implementation.md`](./implementation.md)
- **Review Rubric:** [`docs/engineering/architecture.md`](../../architecture.md), [`docs/engineering/database.md`](../../database.md), TypeScript/Vitest standards, and Nugttah's bilingual envelope (`A002`)

---

## Findings & Resolutions

### Blocking

None.

All acceptance criteria (`AC1`–`AC10`), Modular Monolith boundaries (zero deep cross-module imports, public `index.ts` facade, framework-agnostic `order.service.ts` with zero `express` imports, `order.controller.ts` free of model/repository imports), tenant isolation (`req.merchant.merchantId` enforced on every read and write), exact integer minor-unit math (`SAR`/`KWD`/`AED` with BigInt floor cashback calculation and decimal conversion strictly at the POS HTTP boundary), multi-document ACID transactions (`snapshot` / `majority` / `primary` via `withTransactionRetry` with explicit `ClientSession` propagation), ESR indexes (`database.md` §4.1), `autoIndex: false` in production, zero TTL indexes on `orders`, Nugttah's bilingual response envelope (`A002`), and strict TypeScript/test hygiene (0 `any`, 0 `@ts-ignore`/`@ts-expect-error`, 0 skipped tests) are satisfied.

---

### Minor

#### `M1` — Overly Broad `E11000` Duplicate-Key Catch Around the Entire Transaction
- **File:** `src/modules/orders/order.service.ts:212-302`
- **Rule / Reference:** `docs/engineering/database.md` §5.2 (`order-create` concurrency guard) & `docs/engineering/architecture.md` §3.1 (accurate domain error mapping).
- **Impact:** The `try/catch` wrapping `runTransaction(...)` mapped *any* MongoDB `code === 11000` error from any operation inside the transaction (`orders`, `wallets`, `ledger_entries`, or `outbox_jobs`) to `409 Conflict` (`"Order with this externalOrderId has already been recorded"`).
- **Resolution:** **Resolved** — Scoped the `E11000 → AppError.conflict` `try/catch` directly around `orderRepo.createOrder(...)` inside the transaction callback, and added a unit test in `tests/unit/orders/order.service.test.ts` verifying that an `E11000` from `walletLedger.creditCashback` is not misclassified as a duplicate order `409`.

#### `M2` — `branchId` Added to `AsyncLocalStorage` Correlation Context Only After `createOrder` Completes
- **File:** `src/modules/orders/order.controller.ts:49` and `src/modules/orders/order.service.ts:205`
- **Rule / Reference:** `docs/engineering/architecture.md` §3.1 & `A009` (Observability & Structured Logging correlation context).
- **Impact:** Calling `updateCorrelationContext({ branchId })` in `order.controller.ts` after `orderSvc.createOrder(...)` returned caused in-flight transaction retry warnings and failure logs to omit `branchId`.
- **Resolution:** **Resolved** — Moved `updateCorrelationContext({ branchId })` into `order.service.ts` immediately after active branch resolution and removed the redundant post-call update from `order.controller.ts`. Verified `branchId` appears on live `TransientTransactionError` retry logs during integration tests.

#### `M3` — Incomplete `explain("executionStats")` Verification (Missing `totalDocsExamined` and Zero-`SORT` Assertions)
- **File:** `tests/integration/orders.integration.test.ts:37-40, 769-799`
- **Rule / Reference:** `docs/engineering/database.md` §4.2 Rule 3 (mandatory `.explain("executionStats")` asserting `IXSCAN`, zero unintended `COLLSCAN`, and bounded `totalDocsExamined`) & `A004`.
- **Impact:** The explain checks verified `IXSCAN` and `!COLLSCAN` but did not assert zero blocking in-memory `SORT` stages or bounded `executionStats.totalDocsExamined`.
- **Resolution:** **Resolved** — Updated the helper to `planUsesIndexScanWithoutBlockingSort` (asserting `IXSCAN`, `!COLLSCAN`, and `!SORT`) and added exact `executionStats.totalDocsExamined` assertions (`1`, `2`, `1`) across all three ESR index queries.

#### `M4` — Missing Integration Test Asserting Client-Supplied `merchantId` in Request Body Is Ignored
- **File:** `tests/integration/orders.integration.test.ts:457-513`
- **Rule / Reference:** `docs/engineering/architecture.md` §3.2 & §4 ("Downstream services strictly use `req.merchant.merchantId`; any client-supplied `merchantId` in body/query is ignored or rejected").
- **Impact:** No integration test explicitly sent a spoofed `merchantId` in the request body to verify cross-tenant isolation against body tampering.
- **Resolution:** **Resolved** — Added an integration test assertion in `AC4` sending `merchantId: merchantBId` with Merchant A's `x-pos-token` and verifying the order is persisted strictly under `merchantAId` with zero documents under `merchantBId`.

---

### Nit

#### `N1` — Worker Handler Logs Full `job.payload` (Including `customerPhone` PII)
- **File:** `src/worker.ts:27-36`
- **Rule / Reference:** `docs/engineering/architecture.md` §4 & `A009` / `A012` (structured log hygiene).
- **Impact:** Logging the full `job.payload` object emitted raw `customerPhone` in structured info logs.
- **Resolution:** **Resolved** — Updated `src/worker.ts` to log explicit non-PII fields (`orderId`, `externalOrderId`, `branchId`, `currency`, `netPaidMinor`, `cashbackEarnedMinor`) from `job.payload`.

#### `N2` — Rate Limiter Instances Not Disposed in Integration Test Teardown
- **File:** `tests/integration/orders.integration.test.ts:64, 172-174, 629`
- **Rule / Reference:** Test hygiene (`RateLimiterMiddleware.dispose()`).
- **Impact:** Test rate limiter instances were not explicitly disposed on teardown.
- **Resolution:** **Resolved** — Added `highLimitMerchantLimiter.dispose()` in `afterAll` and wrapped `tightLimiter` usage in `try...finally { tightLimiter.dispose(); }`.

---

## Final Re-Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Formatting | `npm run format:check` | Passed (0 issues) |
| Linting & Boundaries | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Check | `npm run typecheck` | Passed (`tsc --noEmit`, 0 errors) |
| Production Build | `npm run build` | Passed (`dist/` emitted cleanly) |
| Full Test Suite | `npm test` | **Passed (23/23 files, 116/116 tests, 0 failed, 0 skipped)** |

## Sign-Off

Zero unresolved `Blocking`, `Minor`, or `Nit` findings remain (`M1`–`M4`, `N1`, `N2` all resolved). Ready to run **`finalize-task`** for `T005`.
