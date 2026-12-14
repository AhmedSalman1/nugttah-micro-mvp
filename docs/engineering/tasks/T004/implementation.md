# T004 Implementation Summary — Wallet, Double-Entry Ledger, Reward Vouchers & Hold Lifecycle (`wallet-ledger`)

- **Task Reference:** `T004` (`docs/engineering/tasks/T004/task.md`)
- **Branch:** `feat/T004-wallet-ledger`
- **Status:** Implemented & Verified

---

## Files Created & Modified

### Domain Module (`src/modules/wallet-ledger/`)
- **Models (`*.model.ts`):**
  - `src/modules/wallet-ledger/voucher.model.ts` — `vouchers` schema with unique ESR index `{ merchantId: 1, code: 1 }`.
  - `src/modules/wallet-ledger/wallet.model.ts` — `wallets` schema with unique ESR index `{ merchantId: 1, customerPhone: 1 }`.
  - `src/modules/wallet-ledger/wallet-hold.model.ts` — `wallet_holds` schema with ESR indexes `{ merchantId: 1, idempotencyKey: 1 }` (`unique: true`) and `{ status: 1, expiresAt: 1 }` (no TTL index).
  - `src/modules/wallet-ledger/ledger-entry.model.ts` — Append-only `ledger_entries` schema with Mongoose mutation-blocking pre-hooks and ESR indexes `{ merchantId: 1, customerPhone: 1, createdAt: -1 }`, `{ merchantId: 1, referenceId: 1, type: 1 }`, and `{ merchantId: 1, accountType: 1, createdAt: -1 }`.
- **Repositories (`*.repository.ts`):**
  - `src/modules/wallet-ledger/voucher.repository.ts` — Active voucher lookup and atomic single-use `findOneAndUpdate` redemption.
  - `src/modules/wallet-ledger/wallet.repository.ts` — Tenant-scoped balance reads, upsert/credit, atomic `$expr` available-balance hold reservation, confirm debit, and hold release.
  - `src/modules/wallet-ledger/wallet-hold.repository.ts` — Idempotent hold creation, guarded `held → completed` and `held → released` transitions, and expired hold batch query.
  - `src/modules/wallet-ledger/ledger.repository.ts` — Strictly append-only paired double-entry insertion and read-only verification queries (zero update/delete methods).
- **Services & Sweeper (`*.service.ts`, `wallet-hold-sweeper.ts`):**
  - `src/modules/wallet-ledger/voucher.service.ts` — `checkVoucher` and `redeemVoucher` with anti-enumeration vague `404` responses.
  - `src/modules/wallet-ledger/ledger.service.ts` — Double-entry orchestration (`recordCashbackCredit`, `recordWalletRedeemDebit`, `recordReconciliationAdjustment`) enforcing `customerLeg + merchantLeg === 0` per `transactionGroupId`.
  - `src/modules/wallet-ledger/wallet.service.ts` — `getWalletBalance`, `placeHold`, `confirmHold`, `releaseHold`, `creditCashback`, `recordAdjustment`, and `sweepExpiredHolds` using `withTransactionRetry` (`snapshot` / `majority`) and transactional outbox event enqueue (`wallet.hold.completed`).
  - `src/modules/wallet-ledger/wallet-hold-sweeper.ts` — Periodic background sweeper with graceful `stop()` and in-flight drain.
- **HTTP Layer & Public Facade:**
  - `src/modules/wallet-ledger/reward.schema.ts` — Zod 4 schemas for voucher check/redeem, wallet check, hold placement (`Idempotency-Key` header + body), and ObjectId `holdId` params.
  - `src/modules/wallet-ledger/reward.controller.ts` — Express 5 controller with E.164 phone normalization, boundary decimal/minor-unit conversion, `AsyncLocalStorage` `idempotencyKey` binding, and bilingual envelopes.
  - `src/modules/wallet-ledger/reward.routes.ts` — Express 5 router wiring `posAuthMiddleware`, merchant limiter, per-voucher limiters (`5/5s` check, `1/5s` redeem), Zod validation, and controller handlers.
  - `src/modules/wallet-ledger/index.ts` — Public module facade exporting `createWalletLedgerRouter`, `walletLedgerFacade` (`creditCashback`, `recordAdjustment`), `WalletHoldSweeper`, and public DTO/result types.

### App, Worker, Config & Seed Wiring
- `src/app.ts` — Mounted `createWalletLedgerRouter(options.walletLedgerRouterOptions)` under `/api/v1/pos`.
- `src/worker.ts` — Started `WalletHoldSweeper` alongside `OutboxRunner` with coordinated graceful shutdown.
- `src/platform/config/env.ts` & `.env.example` — Added `HOLD_SWEEPER_INTERVAL_MS` (default `30000`) and `HOLD_SWEEPER_BATCH_SIZE` (default `100`).
- `scripts/seed.ts` — Added idempotent sample active vouchers (`WELCOME-SAR-25`, `WELCOME-KWD-5`) for local verification.

### Tests
- `tests/unit/wallet-ledger/reward.schema.test.ts` — 6 unit tests covering Zod schemas, E.164 normalization, and `SAR`/`KWD`/`AED` minor-unit precision.
- `tests/unit/wallet-ledger/ledger.service.test.ts` — 4 unit tests covering double-entry zero-sum invariants and append-only repository guarantees.
- `tests/unit/wallet-ledger/wallet-hold-sweeper.test.ts` — 2 unit tests covering sweeper lifecycle and error resilience.
- `tests/unit/platform/env.test.ts` — Updated to assert `HOLD_SWEEPER_INTERVAL_MS` and `HOLD_SWEEPER_BATCH_SIZE`.
- `tests/integration/wallet-ledger.integration.test.ts` — 12 integration & concurrency tests against MongoDB 8 Replica Set `rs0` covering `AC1`–`AC7` (10-way voucher redeem race, anti-enumeration `404`, `5/5s` & `1/5s` rate limits, `SAR`/`KWD` tenant isolation, 5-way 100% hold concurrency race, idempotency replay & `409` mismatch, confirm/release/sweeper/expiry guards, confirm-vs-release race, append-only ledger guard, facade ACID rollback, and `.explain("executionStats")` `IXSCAN` verification).

---

## Automated Checks Executed

- **ESLint (`npm run lint`):** Passed (0 errors, 0 warnings, including Modular Monolith architectural boundary rules).
- **TypeScript (`npm run typecheck`):** Passed (`tsc --noEmit`, 0 errors).
- **Full Test Suite (`npm test`):** Passed — **20 test files, 87 tests passed, 0 failed, 0 skipped** (53 unit tests + 34 MongoDB `rs0` integration tests).

---

## Live HTTP Verification

Verified against a live Express 5 server connected to local MongoDB 8 Replica Set (`rs0`) over real HTTP requests:
- `POST /api/v1/pos/reward-check`: `401` (missing token), `200` (valid `LIVE-SAR-25`), `404` (vague anti-enumeration on missing code).
- `POST /api/v1/pos/reward-redeem`: `200` (first redemption), `429` with `Retry-After: 5` (second call within 5s).
- `POST /api/v1/pos/wallet/check`: `200` (`currentBalance: 100`, `heldBalance: 0`, `availableBalance: 100`, `currency: "SAR"`).
- `POST /api/v1/pos/wallet/holds`: `400` (`amount > orderTotal`), `200` (partial `40/100` hold -> `remainingDue: 60`, `availableBalance: 60`), `409` (reused `Idempotency-Key` with mismatched amount), `200` (100% `25/25` hold -> `remainingDue: 0`).
- `POST /api/v1/pos/wallet/holds/:holdId/confirm`: `200` (`status: "completed"`, `currentBalance: 60`, `heldBalance: 0`, `availableBalance: 60`).
- `POST /api/v1/pos/wallet/holds/:holdId/release`: `200` (`status: "released"`, `releaseReason: "cancelled"`, `currentBalance: 60`, `heldBalance: 0`, `availableBalance: 60`).

---

## Notable Implementation Details & Deviations

- **Zero unapproved deviations** from `docs/engineering/tasks/T004/task.md`, `architecture.md`, `database.md`, or approved ADRs.
- Concurrent identical `Idempotency-Key` races on `placeHold` are handled both via snapshot lookup inside `withTransactionRetry` and via `E11000` fallback re-read with parameter validation (`409 Conflict` on mismatch).
- `ledger_entries` immutability is enforced at both the repository layer (zero update/delete methods) and the Mongoose schema layer (pre-hooks rejecting all update/replace/delete operations).
