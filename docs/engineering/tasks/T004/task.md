# T004: Wallet, Double-Entry Ledger, Reward Vouchers & Hold Lifecycle (`wallet-ledger`)

## What

Implement the second leaf domain module in the Nugttah Micro-MVP Modular Monolith — **`wallet-ledger`** (`src/modules/wallet-ledger/`) — delivering:
1. **Single-Use POS Reward Vouchers (`reward-check` / `reward-redeem`):** Merchant-scoped voucher eligibility checks and atomic single-use redemption with anti-enumeration vague `404` responses and per-voucher sliding-window rate limits (`5/5s` check, `1/5s` redeem).
2. **Closed-Loop Customer Wallets & Append-Only Double-Entry Ledger:** Merchant-isolated wallets keyed by `(merchantId, customerPhone)` in E.164 format, paired double-entry accounting (`customer_wallet` + `merchant_liability` summing to `0` per `transactionGroupId`), exact GCC integer minor-unit math (`SAR`/`KWD`/`AED`), and strictly append-only ledger enforcement.
3. **Wallet Hold State Machine (`held → completed | released`):** Wallet balance visibility (`currentBalance`, `heldBalance`, `availableBalance = currentBalance - heldBalance`), idempotent hold placement (`Idempotency-Key`, 15-minute expiry, atomic available-balance guard supporting up to 100% of order total), hold confirmation (permanent debit + paired ledger entries), explicit POS release, and a **Background Hold Sweeper** wired into `src/worker.ts` to release expired holds cleanly.
4. **Public Module Facade (`src/modules/wallet-ledger/index.ts`):** Transactional facade methods (`creditCashback`, `recordAdjustment`) accepting an explicit `ClientSession` so downstream modules `orders` (`T005`) and `reconciliation` (`T007`) can execute cross-module ACID transactions without deep imports.

### Deliverables
- **Domain Module (`src/modules/wallet-ledger/`):**
  - `src/modules/wallet-ledger/index.ts` — Public module facade exporting:
    - `createWalletLedgerRouter(options?)` (Express 5 router for POS reward & wallet endpoints)
    - `walletLedgerFacade` (`creditCashback(input, session)`, `recordAdjustment(input, session)`)
    - `WalletHoldSweeper` (periodic sweeper class + single-pass `sweepExpiredHolds(now?)` method for `src/worker.ts` and tests)
    - Public DTO/result types (`VoucherCheckResult`, `VoucherRedeemResult`, `WalletBalanceDto`, `WalletHoldDto`, `CreditCashbackInput`, `CreditCashbackResult`, `RecordAdjustmentInput`, `RecordAdjustmentResult`).
  - **Models (`*.model.ts`):**
    - `src/modules/wallet-ledger/voucher.model.ts` — `vouchers` Mongoose 8 schema, TS interface, and ESR index `{ merchantId: 1, code: 1 }` (`unique: true`).
    - `src/modules/wallet-ledger/wallet.model.ts` — `wallets` Mongoose 8 schema, TS interface, and ESR index `{ merchantId: 1, customerPhone: 1 }` (`unique: true`).
    - `src/modules/wallet-ledger/wallet-hold.model.ts` — `wallet_holds` Mongoose 8 schema, TS interface, and ESR indexes `{ merchantId: 1, idempotencyKey: 1 }` (`unique: true`) and `{ status: 1, expiresAt: 1 }`.
    - `src/modules/wallet-ledger/ledger-entry.model.ts` — `ledger_entries` Mongoose 8 schema (append-only, immutable), TS interface, and ESR indexes `{ merchantId: 1, customerPhone: 1, createdAt: -1 }`, `{ merchantId: 1, referenceId: 1, type: 1 }`, and `{ merchantId: 1, accountType: 1, createdAt: -1 }`.
  - **Repositories (`*.repository.ts`):**
    - `src/modules/wallet-ledger/voucher.repository.ts` — Tenant-scoped active voucher lookup and atomic `findOneAndUpdate` single-use redemption.
    - `src/modules/wallet-ledger/wallet.repository.ts` — Tenant-scoped wallet lookup, upsert/credit (`$inc currentBalanceMinor`), atomic conditional hold placement (`$expr: { $gte: [{ $subtract: ["$currentBalanceMinor", "$heldBalanceMinor"] }, amountMinor] }`), hold confirmation decrement, and hold release decrement. Every method accepts `session?: ClientSession`.
    - `src/modules/wallet-ledger/wallet-hold.repository.ts` — Idempotent hold creation, lookup by `(merchantId, idempotencyKey)` and `(_id, merchantId)`, guarded state transitions (`held → completed`, `held → released`), and expired hold batch query (`{ status: "held", expiresAt: { $lte: now } }`). Every method accepts `session?: ClientSession`.
    - `src/modules/wallet-ledger/ledger.repository.ts` — Strictly append-only `insertPairedEntries(customerLeg, merchantLeg, session)` (no update/delete methods) and read-only balance/statement verification queries.
  - **Services (`*.service.ts` — framework-agnostic, zero `express` imports):**
    - `src/modules/wallet-ledger/voucher.service.ts` — `checkVoucher` and `redeemVoucher` with anti-enumeration vague `404` error on any non-eligible/non-existent/wrong-merchant/expired/already-redeemed/concurrently-lost voucher.
    - `src/modules/wallet-ledger/ledger.service.ts` — Double-entry ledger orchestration (`recordCashbackCredit`, `recordWalletRedeemDebit`, `recordReconciliationAdjustment`), generating a shared `transactionGroupId` (`crypto.randomUUID()`), verifying `customerLeg.amountMinor + merchantLeg.amountMinor === 0`, and computing `balanceAfterMinor`.
    - `src/modules/wallet-ledger/wallet.service.ts` — `getWalletBalance`, `placeHold`, `confirmHold`, `releaseHold`, `creditCashback` (facade target for `orders`), `recordAdjustment` (facade target for `reconciliation`), and `sweepExpiredHolds` (for `WalletHoldSweeper`).
    - `src/modules/wallet-ledger/wallet-hold-sweeper.ts` — Periodic scheduler running `walletService.sweepExpiredHolds()` at a configurable interval with graceful `stop()` and in-flight drain.
  - **HTTP Layer:**
    - `src/modules/wallet-ledger/reward.schema.ts` — Zod 4 schemas for `reward-check`, `reward-redeem`, wallet balance check, wallet hold placement (body + `Idempotency-Key` header), hold confirm, and hold release.
    - `src/modules/wallet-ledger/reward.controller.ts` — Express 5 controller extracting `req.merchant`, normalizing phone numbers via `e164PhoneSchema`, converting decimal currency amounts to/from minor units at the boundary, updating `AsyncLocalStorage` with `idempotencyKey`, and returning Nugttah's bilingual envelope.
    - `src/modules/wallet-ledger/reward.routes.ts` — Express 5 router wiring `posAuthMiddleware`, per-voucher rate limiters (`createRewardCheckRateLimiter`, `createRewardRedeemRateLimiter`), merchant rate limiter (`createMerchantRateLimiter`), Zod validation, and controller handlers.
- **App, Worker, Config & Seed Wiring:**
  - `src/app.ts` — Mount `createWalletLedgerRouter(options.walletLedgerRouterOptions)` under `/api/v1/pos`.
  - `src/worker.ts` — Instantiate and start `WalletHoldSweeper` alongside `OutboxRunner` and stop it cleanly on `SIGINT`/`SIGTERM`.
  - `src/platform/config/env.ts` & `.env.example` — Add `HOLD_SWEEPER_INTERVAL_MS` (default `30000`) and `HOLD_SWEEPER_BATCH_SIZE` (default `100`).
  - `scripts/seed.ts` — Optionally seed sample active vouchers for local HTTP verification (idempotent, non-production only).

### Explicitly Out of Scope
- `orders` module (`POST /api/v1/pos/order-create` — deferred to `T005`).
- `wiser-analytics` module (`T006`) and `reconciliation` module (`T007`).
- Customer mobile app endpoints or voucher creation/campaign management admin UI.
- MongoDB TTL indexes on `vouchers`, `wallets`, `wallet_holds`, or `ledger_entries` (strictly forbidden by `database.md` §4.2 and `A006`).

---

## Why

In the Modular Monolith DAG (`architecture.md` §3.3), `wallet-ledger` is the second zero-dependency leaf module and a direct prerequisite for both `orders` (`creditCashback` inside `order-create`) and `reconciliation` (`recordAdjustment` on operator approval). Implementing `wallet-ledger` before `orders` eliminates mocks across module boundaries and establishes the financial core: anti-enumeration single-use vouchers, closed-loop tenant-isolated wallets, append-only double-entry accounting, concurrency-safe 15-minute wallet holds, and background expiry sweeping.

### Governing Documents
- **PRDs:**
  - [P001 — Merchant Isolation, Bilingual Messaging & Currency Precision](../../../prds/P001-merchant-isolation-and-currency.md)
  - [P003 — POS Order Recording & Loyalty Earning](../../../prds/P003-order-sync-and-loyalty-earn.md) *(Rules 5–7: ledger & balanced accounting invariants)*
  - [P004 — Reward Voucher Redemption & Wallet Hold Lifecycle](../../../prds/P004-reward-redemption-and-wallet-hold.md)
- **ADRs:**
  - [A002 — HTTP Framework, Validation & Response Envelope](../../../adrs/A002-http-and-validation.md)
  - [A003 — Database & ODM (MongoDB 8 Replica Set + Mongoose 8)](../../../adrs/A003-database-and-odm.md)
  - [A004 — MongoDB Multi-Tenant Indexing, Aggregations & Query-Plan Verification](../../../adrs/A004-mongodb-data-modeling-and-performance.md)
  - [A005 — Modular Monolith Architecture](../../../adrs/A005-architecture-style.md)
  - [A006 — Money Precision, Append-Only Double-Entry Ledger & Wallet Hold State Machine](../../../adrs/A006-money-ledger-and-wallet-hold.md)
  - [A007 — Idempotency, Voucher Rate Limiting & Upsert-Only Menu Sync](../../../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)
  - [A008 — Async Outbox & Background Worker](../../../adrs/A008-async-outbox-and-background-worker.md)
  - [A009 — Observability & Safe Data Correction](../../../adrs/A009-observability-and-safe-data-correction.md)
  - [A010 — Authentication Boundary (`x-pos-token` vs Partner Auth)](../../../adrs/A010-authentication-boundary.md)
  - [A011 — Test Framework & MongoDB Integration Test Strategy](../../../adrs/A011-test-framework-and-integration-strategy.md)
- **Engineering Docs:** [architecture.md](../../architecture.md), [database.md](../../database.md)

---

## How

### 1. Modular Monolith & Facade Contract
- `wallet-ledger` has **zero** imports from any other domain module (`pos-sync`, `orders`, `wiser-analytics`, `reconciliation`) and imports shared utilities exclusively from `src/platform/`.
- Intra-module dependency flow strictly points downward (`architecture.md` §3.2):
  `reward.routes.ts` → `reward.schema.ts` / `reward.controller.ts` → `voucher.service.ts` & `wallet.service.ts` → `ledger.service.ts` → `*.repository.ts` → `*.model.ts`.
- Public facade exported from `src/modules/wallet-ledger/index.ts`:
  - `createWalletLedgerRouter(options?)`
  - `walletLedgerFacade.creditCashback(input, session)` — called by `orders` (`T005`) inside the `order-create` transaction to upsert/increment `wallets.currentBalanceMinor` and append paired `cashback_earn` ledger entries.
  - `walletLedgerFacade.recordAdjustment(input, session)` — called by `reconciliation` (`T007`) inside the operator-approved adjustment transaction to adjust `wallets.currentBalanceMinor` and append paired `reconciliation_adjustment` ledger entries.
  - `WalletHoldSweeper` — wired into `src/worker.ts`.

### 2. Core Flows & Transaction Boundaries (`database.md` §5.2)

#### A. Voucher Check & Atomic Single-Use Redemption (`voucher.service.ts`)
- **Check (`reward-check`):** Queries `vouchers` by `{ merchantId, code, status: "active", expiresAt: { $gt: now } }`. Returns `200` with `{ code, value, currency, expiresAt }` (converted to decimal at the controller boundary). Any miss (non-existent, wrong merchant, redeemed, expired) throws the exact same vague `AppError.notFound({ en: "Reward voucher not found or unavailable", ar: "قسيمة المكافأة غير موجودة أو غير متاحة" })`.
- **Redeem (`reward-redeem`):** Executes a single atomic `findOneAndUpdate`:
  - Filter: `{ merchantId, code, status: "active", expiresAt: { $gt: now } }`
  - Update: `{ $set: { status: "redeemed", redeemedAt: now, redeemedOrderRef } }`
  - Options: `{ new: true }`
  - Winning caller receives `200`; any concurrent loser, already-redeemed, expired, wrong-merchant, or non-existent code receives the **exact same vague `404`** (anti-enumeration per `P004` Rule 3 & `A007`).

#### B. Wallet Balance Check (`wallet.service.ts`)
- Normalizes `customerPhone` to E.164 (`e164PhoneSchema`).
- Reads `wallets` by `{ merchantId, customerPhone }` without creating a document if none exists.
- Computes `availableBalanceMinor = currentBalanceMinor - heldBalanceMinor` (or `0 / 0 / 0` if no wallet exists yet).
- Controller formats minor units via `fromMinorUnits` to decimal currency units in the response.

#### C. Place Wallet Hold (`held`) — Multi-Document ACID Transaction (`withTransactionRetry`)
- Requires non-empty `Idempotency-Key` header (bound to `AsyncLocalStorage` correlation context).
- Validates `amountMinor > 0`, `orderTotalMinor > 0`, and `amountMinor <= orderTotalMinor` (allowing up to 100% of the order total per `P004` Rule 11).
- Inside `withTransactionRetry` (`snapshot` / `majority`):
  1. Checks for an existing `wallet_holds` document matching `{ merchantId, idempotencyKey }` (idempotency fast-path; also catches `E11000` on concurrent identical-key races and re-reads the committed hold):
     - If `customerPhone`, `orderTotalMinor`, and `amountMinor` match the existing hold, returns `200` with the original recorded hold without double-holding.
     - If any of `customerPhone`, `orderTotalMinor`, or `amountMinor` differs from the existing hold for the same `Idempotency-Key`, rejects with `409 Conflict`.
  2. Executes atomic conditional update on `wallets`:
     - Filter: `{ merchantId, customerPhone, $expr: { $gte: [{ $subtract: ["$currentBalanceMinor", "$heldBalanceMinor"] }, amountMinor] } }`
     - Update: `{ $inc: { heldBalanceMinor: amountMinor } }`
     - If no document matches, aborts transaction and throws `400 Bad Request` (`Insufficient available wallet balance` / `الرصيد المتاح في المحفظة غير كافٍ`).
  3. Inserts `wallet_holds` document with `status: "held"`, `expiresAt: new Date(now + 15 * 60 * 1000)`, `remainingDueMinor: orderTotalMinor - amountMinor`, `currency: merchant.currency`.
  4. Returns hold details (`holdId`, `status`, `orderTotal`, `redeemedAmount`, `remainingDue`, `currency`, `expiresAt`, updated `availableBalance`).

#### D. Confirm Wallet Hold (`held → completed`) — Multi-Document ACID Transaction (`withTransactionRetry`)
- Inside `withTransactionRetry` (`snapshot` / `majority`):
  1. Attempts guarded transition on `wallet_holds`:
     - Filter: `{ _id: holdId, merchantId, status: "held", expiresAt: { $gt: now } }`
     - Update: `{ $set: { status: "completed", completedAt: now } }`
  2. If no document matched, fetches `{ _id: holdId, merchantId }`:
     - Not found → `404 Not Found`.
     - Already `completed` → idempotent `200` returning the completed hold.
     - Already `released`, or still `held` with `expiresAt <= now` (expired) → `409 Conflict` without touching `wallets` or `ledger_entries`.
  3. On transition success:
     - Updates `wallets`: `{ $inc: { currentBalanceMinor: -amountMinor, heldBalanceMinor: -amountMinor } }` (returning updated `currentBalanceMinor`).
     - Appends paired `ledger_entries` via `ledgerService.recordWalletRedeemDebit`:
       - `customer_wallet` leg: `amountMinor: -hold.amountMinor`, `balanceAfterMinor: updatedWallet.currentBalanceMinor`
       - `merchant_liability` leg: `amountMinor: +hold.amountMinor`, `balanceAfterMinor: merchantLiabilityBalanceAfter` (maintaining double-entry invariant: paired `amountMinor` sums to `0`, shared `transactionGroupId`).
       - `type: "wallet_redeem"`, `referenceId: hold._id.toString()`.
     - Enqueues a `wallet.hold.completed` event into `outbox_jobs` inside the same ACID transaction (`outboxRepository.enqueue(..., session)`).

#### E. Release Wallet Hold (`held → released`) — POS Cancel & 15-Minute Sweeper
- Inside `withTransactionRetry` (`snapshot` / `majority`):
  1. Guarded transition on `wallet_holds`:
     - Filter: `{ _id: holdId, merchantId, status: "held" }`
     - Update: `{ $set: { status: "released", releasedAt: now, releaseReason } }` (`"cancelled"` for POS cancel, `"expired"` for sweeper).
  2. If no document matched (for POS cancel):
     - Not found → `404 Not Found`.
     - Already `released` → idempotent `200`.
     - Already `completed` → `409 Conflict`.
  3. On transition success:
     - Decrements `wallets.heldBalanceMinor` by `-amountMinor` (`currentBalanceMinor` untouched, **zero** debit ledger entry).
- **Background Hold Sweeper (`wallet-hold-sweeper.ts`):**
  - Periodically queries `wallet_holds` using index `{ status: 1, expiresAt: 1 }` for `{ status: "held", expiresAt: { $lte: now } }` (bounded batch size).
  - Releases each expired hold via the same transactional `releaseHold` (`releaseReason: "expired"`) so concurrent POS confirm/cancel calls cannot race with the sweeper.

### 3. Database Collections & ESR Indexes (`database.md` §2 & §4.1)
- `vouchers`: `{ merchantId: 1, code: 1 }` (`unique: true`)
- `wallets`: `{ merchantId: 1, customerPhone: 1 }` (`unique: true`)
- `wallet_holds`:
  - `{ merchantId: 1, idempotencyKey: 1 }` (`unique: true`)
  - `{ status: 1, expiresAt: 1 }`
- `ledger_entries`:
  - `{ merchantId: 1, customerPhone: 1, createdAt: -1 }`
  - `{ merchantId: 1, referenceId: 1, type: 1 }`
  - `{ merchantId: 1, accountType: 1, createdAt: -1 }`
- All models set `autoIndex: process.env.NODE_ENV !== "production"` and prohibit TTL indexes.

### 4. Test Plan (`Vitest 3` + `Supertest 7` + MongoDB 8 `rs0`)
- **Unit Tests (`tests/unit/wallet-ledger/`):**
  - Zod schema validation (voucher codes, E.164 phone normalization, GCC currency precision for `SAR`/`KWD`/`AED`, `Idempotency-Key` header, `amount > orderTotal` rejection).
  - Ledger double-entry invariant tests (paired legs sum to `0`, append-only guard).
  - `WalletHoldSweeper` lifecycle and error-resilience unit tests.
- **Integration & Concurrency Tests (`tests/integration/wallet-ledger.integration.test.ts`):**
  - Voucher check & atomic single-use redemption: 10 parallel `reward-redeem` calls → exactly 1 `200` and 9 vague `404`s; anti-enumeration check confirming identical `404` body/status for non-existent, expired, already-used, and other-merchant vouchers.
  - Per-voucher rate limits: 6th `reward-check` in 5s → `429` with `Retry-After`; 2nd `reward-redeem` in 5s → `429` with `Retry-After`.
  - Wallet balance check for existing & new customers, plus cross-merchant tenant isolation (same phone across Merchant A `SAR` and Merchant B `KWD`).
  - Full (100%) and partial wallet payment holds (`remainingDue` exactness in `SAR` and `KWD`).
  - **Concurrency race:** 5 parallel holds for 100% of balance → exactly 1 succeeds, 4 fail, `availableBalanceMinor` never drops below `0`, `WriteConflict` retries cleanly.
  - **Idempotency:** Retrying `placeHold` with the same `Idempotency-Key` (sequentially and concurrently) returns the original hold without double-holding.
  - **Hold confirmation & release:** `held → completed` deducts `currentBalanceMinor` & `heldBalanceMinor` and appends paired `ledger_entries` summing to `0`; `held → released` (POS cancel & 15-minute sweeper) restores `availableBalanceMinor` with zero ledger debit; race between `confirm` and `release`/sweeper results in exactly one terminal state.
  - **Facade integration:** `creditCashback` and `recordAdjustment` inside an external ACID transaction commit and rollback atomically.
  - **Query-plan verification (`.explain("executionStats")`):** Assert `IXSCAN` and zero `COLLSCAN` on voucher lookup, wallet lookup, hold lookup by `idempotencyKey`, expired hold sweeper query (`{ status: 1, expiresAt: 1 }`), and ledger history query.

---

## API

All routes are mounted under `/api/v1/pos`, protected by `posAuthMiddleware` (`x-pos-token`), and return Nugttah's bilingual envelope `{ statusCode, message: { en, ar }, data }`.

| Method | Path | Rate Limit | Required Headers | Request Body / Params | Success (`200`) `data` | Error Status Codes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/pos/reward-check` | Per-voucher `5 / 5s` + Merchant limiter | `x-pos-token` | `{ code: string }` | `{ code, value, currency, expiresAt }` | `400`, `401`, `404` (vague), `429` |
| `POST` | `/api/v1/pos/reward-redeem` | Per-voucher `1 / 5s` + Merchant limiter | `x-pos-token` | `{ code: string, externalOrderRef?: string }` | `{ code, status: "redeemed", value, currency, redeemedAt, redeemedOrderRef }` | `400`, `401`, `404` (vague), `429` |
| `POST` | `/api/v1/pos/wallet/check` | Merchant limiter | `x-pos-token` | `{ customerPhone: string }` | `{ customerPhone, currency, currentBalance, heldBalance, availableBalance }` | `400`, `401`, `429` |
| `POST` | `/api/v1/pos/wallet/holds` | Merchant limiter | `x-pos-token`, `Idempotency-Key` | `{ customerPhone: string, orderTotal: number \| string, amount: number \| string }` | `{ holdId, status: "held", customerPhone, currency, orderTotal, amount, remainingDue, expiresAt, availableBalance }` | `400`, `401`, `409`, `429` |
| `POST` | `/api/v1/pos/wallet/holds/:holdId/confirm` | Merchant limiter | `x-pos-token` | Params: `holdId` (ObjectId) | `{ holdId, status: "completed", customerPhone, currency, amount, completedAt, currentBalance, heldBalance, availableBalance }` | `400`, `401`, `404`, `409`, `429` |
| `POST` | `/api/v1/pos/wallet/holds/:holdId/release` | Merchant limiter | `x-pos-token` | Params: `holdId` (ObjectId) | `{ holdId, status: "released", releaseReason: "cancelled", customerPhone, currency, amount, releasedAt, currentBalance, heldBalance, availableBalance }` | `400`, `401`, `404`, `409`, `429` |

---

## Acceptance Criteria

- **AC1 (Voucher Check & Atomic Single-Use Redeem):** Valid merchant-scoped voucher passes `reward-check`; concurrent `reward-redeem` requests result in exactly one `200` and all losers receiving the vague `404`.
- **AC2 (Voucher Anti-Enumeration):** Non-existent, expired, already-redeemed, and other-merchant vouchers all return the exact same vague `404` status code and bilingual message on both `reward-check` and `reward-redeem`.
- **AC3 (Per-Voucher Rate Limits):** Exceeding `5` `reward-check` calls in `5s` or `1` `reward-redeem` call in `5s` for the same `(merchantId, code)` returns `429 Too Many Requests` in the bilingual envelope with `Retry-After`.
- **AC4 (Wallet Balance & Multi-Tenant / GCC Precision):** Wallet balance returns exact decimal `currentBalance`, `heldBalance`, and `availableBalance` for `SAR` (2 decimals), `KWD` (3 decimals), and `AED` (2 decimals), isolated per `(merchantId, customerPhone)` with zero floating-point drift.
- **AC5 (Hold Placement, Partial & 100% Payment, Concurrency & Idempotency):** Placing a hold reduces `availableBalance` immediately, supports up to `100%` of `orderTotal` with exact `remainingDue`, rejects insufficient available balance with `400 Bad Request` and prevents negative `availableBalance` under concurrent requests (retrying `WriteConflict` cleanly), returns the original hold on identical `Idempotency-Key` retries, and rejects `Idempotency-Key` reuse with mismatched parameters with `409 Conflict`.
- **AC6 (Hold Confirm, Release & 15-Minute Sweeper):** Confirming (`held → completed` with `expiresAt > now`) atomically deducts `currentBalance` & `heldBalance`, appends balanced double-entry `ledger_entries` (paired sum `== 0`), and enqueues `wallet.hold.completed` into `outbox_jobs`; expired unswept holds are rejected on `confirm` with `409 Conflict`; cancelling or expiring via `WalletHoldSweeper` (`held → released`) restores `availableBalance` without altering `currentBalance` or writing any debit ledger entry.
- **AC7 (Public Facade & Modular Monolith Boundaries):** `wallet-ledger` has zero imports from other domain modules, exposes `creditCashback` and `recordAdjustment` exclusively via `src/modules/wallet-ledger/index.ts`, passes `eslint` boundary checks, and passes `.explain("executionStats")` `IXSCAN` verification on all critical queries.

---

## Open Questions

None.

