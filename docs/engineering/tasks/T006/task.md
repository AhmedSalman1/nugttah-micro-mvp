# T006: Wiser Daily UTC Rollups, Read Facades & Background Worker (`wiser-analytics` — Part 1)

## What

Implement the data foundation, cross-module read-only aggregation facades, daily UTC rollup engine, and background worker scheduler for the **`wiser-analytics`** module (`src/modules/wiser-analytics/`), enabling fast, idempotent pre-aggregation of completed UTC days into `daily_analytics` without degrading live POS operations.

### Deliverables
- **Cross-Module Read-Only Aggregation Facades (Zero Deep Imports per `architecture.md` §3.3):**
  - `src/modules/orders/` (`order.repository.ts`, `order.service.ts`, `index.ts`):
    - Extend `ordersFacade` with index-backed read-only aggregation method `aggregateOrdersForWiser(input, session?)` returning per-branch closed-order metrics (`orderCount`, `grossSalesMinor`, `netPaidMinor`, `cashbackEarnedMinor`, `walletRedeemedMinor`, `uniqueCustomersCount`, `repeatCustomersCount`, and per-item `itemStats[]` with `externalItemId`, `name`, `unitsSold`, `grossRevenueMinor`) for a given `{ merchantId, startUtc, endUtc, branchId? }`.
  - `src/modules/wallet-ledger/` (`ledger.repository.ts`, `ledger.service.ts`, `index.ts`):
    - Extend `walletLedgerFacade` with index-backed read-only aggregation method `aggregateLoyaltyLedgerForWiser(input, session?)` querying `ledger_entries` (`accountType: "customer_wallet"`) via `{ merchantId: 1, accountType: 1, createdAt: -1 }` to return exact `cashbackIssuedMinor` and `cashbackRedeemedMinor` (including any `reconciliation_adjustment` impact) for `{ merchantId, startUtc, endUtc }`.
- **Platform Tenant Helper (`src/platform/tenant/tenant.repository.ts`):**
  - Add `findActiveMerchantIds(session?)` (returning active merchant IDs for the periodic background rollup scheduler).
- **Wiser Analytics Data & Rollup Layer (`src/modules/wiser-analytics/`):**
  - `src/modules/wiser-analytics/daily-analytics.model.ts` — `daily_analytics` Mongoose 8 schema, TypeScript document interface (`DailyAnalyticsDocument`, `DailyItemStat`), and ESR unique index `{ merchantId: 1, dateUtc: 1, branchId: 1 }` (`unique: true`, `autoIndex: process.env.NODE_ENV !== "production"`).
  - `src/modules/wiser-analytics/daily-analytics.repository.ts` — Tenant-scoped Mongoose repository providing `upsertDailyRollup(...)`, `findByDateRange({ merchantId, startDateUtc, endDateUtc, branchId? })`, and `deleteStaleBranchRollups` / cleanup helpers as needed. Every method requires `merchantId` and accepts optional `session?: ClientSession`.
  - `src/modules/wiser-analytics/wiser-rollup.service.ts` — Framework-agnostic domain service (zero `express` imports) implementing:
    - UTC day boundary utilities (`formatUtcDate`, `getUtcDayBounds`, `getPreviousUtcDate`, `isCompletedUtcDay`)
    - `rollupMerchantDay(merchantId, dateUtc, now?)` — validates `dateUtc` is a completed UTC day (`dateUtc < todayUtc`), aggregates closed orders per branch via `ordersFacade.aggregateOrdersForWiser` and merchant-wide loyalty ledger totals via `walletLedgerFacade.aggregateLoyaltyLedgerForWiser`, and idempotently upserts:
      1. One **branch-level** `daily_analytics` document per active branch (`branchId: ObjectId`) with branch-attributed `cashbackIssuedMinor` (`sum(orders.cashbackEarnedMinor)`) and `cashbackRedeemedMinor` (`sum(orders.walletRedeemedMinor)`), plus order totals, customer counts, and `itemStats[]`.
      2. One **merchant-level** `daily_analytics` document (`branchId: null`) per `(merchantId, dateUtc)` with merchant-wide order totals, deduplicated merchant-wide customer counts (`uniqueCustomersCount`, `repeatCustomersCount`), merged `itemStats[]`, and ledger-exact `cashbackIssuedMinor` / `cashbackRedeemedMinor` directly from `ledger_entries` (matching `P005` AC3, including `reconciliation_adjustment` entries).
    - `rollupMerchantDateRange(merchantId, startDateUtc, endDateUtc, now?)` — idempotent multi-day backfill helper
    - `runDailyRollupForAllMerchants(now?)` — iterates active merchants and rolls up the previous completed UTC day (`yesterdayUtc`), isolating per-merchant errors so one merchant failure never blocks others.
  - `src/modules/wiser-analytics/wiser-rollup.scheduler.ts` — Periodic background scheduler (`WiserRollupScheduler`) modeled after `WalletHoldSweeper` with configurable `intervalMs`, `start()`, graceful `stop()` with in-flight drain, and single-pass `runRollupPass(now?)` for deterministic testing.
  - `src/modules/wiser-analytics/index.ts` — Public module facade exporting `wiserRollupService`, `WiserRollupScheduler`, `dailyAnalyticsRepository` (or facade read helpers for `T007`), and public DTO/result types.
- **Worker & Config Wiring:**
  - `src/platform/config/env.ts` & `.env.example` — Add `WISER_ROLLUP_INTERVAL_MS` (default `3_600_000` = 1 hour, min `1000`).
  - `src/worker.ts` — Instantiate and start `WiserRollupScheduler` alongside `OutboxRunner` and `WalletHoldSweeper`, stopping it cleanly on `SIGINT`/`SIGTERM`. Extend the `"order.created"` outbox handler so that if an order's `completedAt` falls on an **already-completed past UTC day** (e.g., an offline POS terminal syncing yesterday's orders after an outage), it automatically runs an idempotent `wiserRollupService.rollupMerchantDay(merchantId, orderDateUtc)` to self-heal `daily_analytics`; orders in the current in-progress UTC day remain lightweight structured logging only.

### Explicitly Out of Scope
- **Wiser Partner Analytics HTTP API (`T007` — deferred follow-up task from Scope Gate):** `wiser.routes.ts`, `wiser.schema.ts`, `wiser.controller.ts`, `wiser.service.ts`, `src/app.ts` mounting under `/api/v1/partner/wiser`, and the 3 hybrid HTTP views (Business Health Summary, Menu Engineering, Loyalty ROI).
- **Daily POS Reconciliation (`T008`):** `src/modules/reconciliation/` and operator-approved `order-update` adjustments.
- Customer mobile app analytics or Partner Portal frontend UI.

---

## Why

Multi-month Wiser analytics queries over raw `orders` during Thursday/Friday dinner peaks would compete with live POS writes and risk `COLLSCAN` latency spikes ([P005](../../../prds/P005-wiser-merchant-analytics.md) Rule 3, [A004](../../../adrs/A004-mongodb-data-modeling-and-performance.md)). Building the `daily_analytics` rollup store, read-only cross-module aggregation facades (`ordersFacade`, `walletLedgerFacade`), and the background `WiserRollupScheduler` first establishes a clean, independently testable data pipeline that leaves `main` green and unlocks the hybrid HTTP reporting layer in `T007` without violating Modular Monolith boundaries ([A005](../../../adrs/A005-architecture-style.md)).

### Governing Documents
- **PRDs:**
  - [P001 — Merchant Isolation, Bilingual Messaging & Currency Precision](../../../prds/P001-merchant-isolation-and-currency.md)
  - [P005 — Wiser Merchant Analytics & Menu Engineering](../../../prds/P005-wiser-merchant-analytics.md)
- **ADRs:**
  - [A003 — Database & ODM (MongoDB 8 Replica Set + Mongoose 8)](../../../adrs/A003-database-and-odm.md)
  - [A004 — MongoDB Multi-Tenant Indexing, Aggregations & Query-Plan Verification](../../../adrs/A004-mongodb-data-modeling-and-performance.md)
  - [A005 — Modular Monolith Architecture](../../../adrs/A005-architecture-style.md)
  - [A006 — Money Precision, Append-Only Double-Entry Ledger & Wallet Hold](../../../adrs/A006-money-ledger-and-wallet-hold.md)
  - [A008 — MongoDB Transactional Outbox & Background Worker](../../../adrs/A008-async-outbox-and-background-worker.md)
  - [A009 — Observability & Safe Data Correction](../../../adrs/A009-observability-and-safe-data-correction.md)
  - [A011 — Test Framework & MongoDB Integration Test Strategy](../../../adrs/A011-test-framework-and-integration-strategy.md)
- **Engineering Specs:**
  - [architecture.md](../../architecture.md) (§2.3, §3.2–§3.4, §5)
  - [database.md](../../database.md) (§2, §3, §4.1–§4.2)

---

## How

### 1. Modular Monolith Boundaries & Public Facades (`architecture.md` §3.3)
- `src/modules/wiser-analytics/` imports **only** from:
  - `src/platform/*` (config, errors, logging, money, tenant)
  - `src/modules/orders/index.ts` (`ordersFacade.aggregateOrdersForWiser`)
  - `src/modules/wallet-ledger/index.ts` (`walletLedgerFacade.aggregateLoyaltyLedgerForWiser`)
- `wiser-analytics` MUST NEVER import internal files from `orders` or `wallet-ledger` (e.g., `order.model.ts`, `ledger-entry.model.ts`) and MUST NEVER mutate `orders` or `wallet-ledger` collections (enforced by ESLint `no-restricted-imports`).

### 2. Layer Breakdown
| File | Responsibility |
| :--- | :--- |
| `src/modules/orders/order.repository.ts` & `order.service.ts` & `index.ts` | Add `aggregateOrdersForWiser({ merchantId, startUtc, endUtc, branchId? }, session?)`: MongoDB aggregation pipeline starting with `$match: { merchantId, completedAt: { $gte: startUtc, $lt: endUtc }, ...(branchId ? { branchId } : {}), status: "closed" }` (hitting ESR index `{ merchantId: 1, completedAt: -1, branchId: 1 }` or `{ merchantId: 1, branchId: 1, completedAt: -1 }`), computing per-branch order totals, customer frequency (`uniqueCustomersCount`, `repeatCustomersCount` for `customerPhone !== null`), and per-item `itemStats[]` via `$facet`. |
| `src/modules/wallet-ledger/ledger.repository.ts` & `ledger.service.ts` & `index.ts` | Add `aggregateLoyaltyLedgerForWiser({ merchantId, startUtc, endUtc }, session?)`: MongoDB aggregation pipeline starting with `$match: { merchantId, accountType: "customer_wallet", createdAt: { $gte: startUtc, $lt: endUtc } }` (hitting ESR index `{ merchantId: 1, accountType: 1, createdAt: -1 }`), summing `cashback_earn` credits as `cashbackIssuedMinor` and `wallet_redeem` debits (absolute value) as `cashbackRedeemedMinor` (plus net adjustments). |
| `src/platform/tenant/tenant.repository.ts` | Add `findActiveMerchantIds(session?)` querying `{ isActive: true }` with `_id` projection. |
| `src/modules/wiser-analytics/daily-analytics.model.ts` | Mongoose 8 `DailyAnalyticsModel` (`daily_analytics` collection) with strict TypeScript interfaces, embedded `itemStats[]` sub-schema, integer `*Minor` validators, `dateUtc` (`YYYY-MM-DD`) validation, and unique ESR index `{ merchantId: 1, dateUtc: 1, branchId: 1 }`. |
| `src/modules/wiser-analytics/daily-analytics.repository.ts` | Tenant-scoped repository with `upsertDailyRollup` (`findOneAndUpdate` with `upsert: true` keyed by `{ merchantId, dateUtc, branchId }`) and `findByDateRange({ merchantId, startDateUtc, endDateUtc, branchId? })`. |
| `src/modules/wiser-analytics/wiser-rollup.service.ts` | Pure framework-agnostic rollup engine: UTC date helpers, `rollupMerchantDay`, `rollupMerchantDateRange`, and `runDailyRollupForAllMerchants`. Rejects attempts to roll up the current in-progress or future UTC day (preserving hybrid separation). |
| `src/modules/wiser-analytics/wiser-rollup.scheduler.ts` | Periodic worker scheduler (`WiserRollupScheduler`) running `runDailyRollupForAllMerchants` on `WISER_ROLLUP_INTERVAL_MS` with graceful shutdown and in-flight drain. |
| `src/modules/wiser-analytics/index.ts` | Public facade exporting `wiserRollupService`, `WiserRollupScheduler`, `dailyAnalyticsRepository` read types, and rollup result types. |

### 3. Database Collection & ESR Indexes (`database.md` §2, §4.1)
- **Collection:** `daily_analytics`
  - `_id: ObjectId`
  - `merchantId: ObjectId` (required)
  - `branchId: ObjectId | null` (`ObjectId` for per-branch daily rollups; `null` for the merchant-level daily rollup containing ledger-exact `cashbackIssuedMinor` and `cashbackRedeemedMinor`)
  - `dateUtc: string` (`YYYY-MM-DD`, required)
  - `orderCount: number` (non-negative integer)
  - `grossSalesMinor: number` (non-negative integer)
  - `netPaidMinor: number` (non-negative integer)
  - `uniqueCustomersCount: number` (non-negative integer)
  - `repeatCustomersCount: number` (non-negative integer)
  - `cashbackIssuedMinor: number` (non-negative integer)
  - `cashbackRedeemedMinor: number` (non-negative integer)
  - `itemStats: Array<{ externalItemId: string; name: { en: string; ar: string }; unitsSold: number; grossRevenueMinor: number }>`
  - `computedAt: Date` (UTC)
- **ESR Index:**
  - `{ merchantId: 1, dateUtc: 1, branchId: 1 }` (`unique: true`) — guarantees idempotent daily rollup upserts and index-backed date-range reads for `T007`.
- **No TTL index** on `daily_analytics`.
- **Transaction Boundary:** `daily_analytics` upserts are idempotent single-document `findOneAndUpdate(..., { upsert: true })` operations; no multi-document financial mutation occurs in `wiser-analytics`.

### 4. Test Plan (`Vitest 3` + MongoDB 8 Replica Set `rs0`)
- **Unit Tests (`tests/unit/wiser-analytics/`):**
  - `wiser-rollup.service.test.ts`: Tests UTC date boundary calculations, rejecting current/future UTC day rollups, empty-day handling, multi-branch aggregation mapping, repeat customer counting (`>= 2` closed orders vs anonymous `null` phone excluded), exact minor-unit math (`SAR`/`KWD`/`AED`), and per-merchant error isolation in `runDailyRollupForAllMerchants`.
  - `wiser-rollup.scheduler.test.ts`: Tests `start()`, `stop()`, in-flight pass drain, and error resilience without crashing the worker loop.
- **Integration Tests (`tests/integration/wiser-analytics/`):**
  - End-to-end rollup against live MongoDB 8 Replica Set (`rs0`) using real `orders` and `ledger_entries`:
    - Closed orders across multiple branches + anonymous orders + repeat customers + voided/refunded orders (verifying voided/refunded are excluded).
    - Idempotent re-run: running `rollupMerchantDay` twice for the same `(merchantId, dateUtc)` produces the exact same `daily_analytics` documents with zero duplicates and updated `computedAt`.
    - Multi-tenant isolation: Merchant A's rollup never includes Merchant B's orders or ledger entries.
    - Multi-day backfill (`rollupMerchantDateRange`) across consecutive completed UTC days.
    - **`explain("executionStats")` verification (`A004`):** Asserts `IXSCAN` (zero `COLLSCAN`) for:
      1. `orders` aggregation pipeline (`{ merchantId, completedAt: { $gte, $lt }, status: "closed" }`)
      2. `orders` branch-filtered aggregation pipeline (`{ merchantId, branchId, completedAt: { $gte, $lt }, status: "closed" }`)
      3. `ledger_entries` Loyalty ROI aggregation pipeline (`{ merchantId, accountType: "customer_wallet", createdAt: { $gte, $lt } }`)
      4. `daily_analytics` date-range query (`{ merchantId, dateUtc: { $gte, $lte } }`).

---

## API

N/A — no HTTP endpoints added or changed. *(Wiser Partner Analytics HTTP endpoints are deferred to `T007` per the Scope Gate.)*

---

## Acceptance Criteria

- **AC1:** `ordersFacade.aggregateOrdersForWiser` and `walletLedgerFacade.aggregateLoyaltyLedgerForWiser` are exposed via their respective `index.ts` facades with zero deep cross-module imports (verified by ESLint).
- **AC2:** Running `wiserRollupService.rollupMerchantDay(merchantId, dateUtc)` for a completed UTC day accurately upserts both per-branch documents (`branchId: ObjectId`, with branch-attributed `cashbackEarnedMinor`/`walletRedeemedMinor` from closed orders) and a merchant-level document (`branchId: null`, with merchant-wide deduplicated customer counts and ledger-exact `cashbackIssuedMinor`/`cashbackRedeemedMinor` from `ledger_entries`), while excluding `voided`/`refunded` orders and anonymous (`null`) phones from customer counts.
- **AC3:** All monetary fields in `daily_analytics` are stored as exact integer minor units with zero floating-point drift across `SAR`, `KWD`, and `AED`.
- **AC4:** Re-running a rollup for the same `(merchantId, dateUtc)` is strictly idempotent via the unique index `{ merchantId: 1, dateUtc: 1, branchId: 1 }` (no duplicate documents for either branch-level or `branchId: null` merchant-level rows).
- **AC5:** Attempting to roll up the current in-progress UTC day or a future UTC date is rejected cleanly so historical rollups never collide with live current-day reporting.
- **AC6:** `WiserRollupScheduler` is wired into `src/worker.ts` alongside `OutboxRunner` and `WalletHoldSweeper`, configured via `WISER_ROLLUP_INTERVAL_MS`, isolates per-merchant failures, and drains gracefully on `SIGINT`/`SIGTERM`.
- **AC7:** The `"order.created"` outbox handler in `src/worker.ts` automatically triggers an idempotent `rollupMerchantDay(merchantId, orderDateUtc)` when `completedAt` falls on a completed past UTC day (self-healing historical rollups for late-synced POS orders), while logging-only for current-day orders.
- **AC8:** Complete tenant isolation: Merchant A's rollup never reads or aggregates Merchant B's `orders` or `ledger_entries`.
- **AC9:** `.explain("executionStats")` integration tests verify `IXSCAN` (zero `COLLSCAN`) on `orders`, `ledger_entries`, and `daily_analytics` Wiser queries.

---

## Open Questions

None.
