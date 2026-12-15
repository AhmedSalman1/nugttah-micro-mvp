# T006 Implementation Summary — Wiser Daily UTC Rollups, Read Facades & Background Worker

- **Task:** `T006` ([task.md](./task.md))
- **Branch:** `feat/T006-wiser-daily-rollups`

## Files Created & Modified

### Cross-Module Read-Only Aggregation Facades & Tenant Helper
- `src/modules/orders/order.repository.ts` — Added `buildOrdersWiserPipeline` and `orderRepository.aggregateForWiser` using `$match` + `$facet` to compute per-branch and merchant-wide closed-order totals, deduplicated customer/repeat counts (excluding `null`/empty `customerPhone`), and sorted per-item `itemStats[]` in a single index-backed pass.
- `src/modules/orders/order.service.ts` & `src/modules/orders/index.ts` — Exposed `ordersFacade.aggregateOrdersForWiser` and its DTO types on the public facade.
- `src/modules/wallet-ledger/ledger.repository.ts` — Added `buildLoyaltyLedgerWiserPipeline` and `ledgerRepository.aggregateLoyaltyForWiser` querying `ledger_entries` (`accountType: "customer_wallet"`) via `{ merchantId: 1, accountType: 1, createdAt: -1 }` to return exact `cashbackIssuedMinor` (incorporating `reconciliation_adjustment`), `cashbackRedeemedMinor`, and `reconciliationAdjustmentMinor`.
- `src/modules/wallet-ledger/ledger.service.ts` & `src/modules/wallet-ledger/index.ts` — Exposed `walletLedgerFacade.aggregateLoyaltyLedgerForWiser` and its DTO types on the public facade.
- `src/platform/tenant/tenant.repository.ts` — Added `findActiveMerchantIds(session?)` projecting `_id` for active merchants.

### Wiser Analytics Module (`src/modules/wiser-analytics/`)
- `src/modules/wiser-analytics/daily-analytics.model.ts` — Created `DailyAnalyticsModel` (`daily_analytics` collection) with strict TypeScript interfaces, embedded `itemStats[]` sub-schema, non-negative integer validators for all `*Minor`/count fields, `dateUtc` (`YYYY-MM-DD`) validation, `autoIndex: process.env["NODE_ENV"] !== "production"`, unique ESR index `{ merchantId: 1, dateUtc: 1, branchId: 1 }`, and no TTL index.
- `src/modules/wiser-analytics/daily-analytics.repository.ts` — Created tenant-scoped repository with `upsertDailyRollup`, `findByDateRange`, and `deleteStaleBranchRollups` (all accepting optional `ClientSession`).
- `src/modules/wiser-analytics/wiser-rollup.service.ts` — Implemented framework-agnostic rollup engine with UTC date utilities (`formatUtcDate`, `parseUtcDate`, `getUtcDayBounds`, `getPreviousUtcDate`, `isCompletedUtcDay`), `rollupMerchantDay`, `rollupMerchantDateRange`, `runDailyRollupForAllMerchants` (with per-merchant error isolation), and `handleOrderCreatedForHistoricalSelfHeal`.
- `src/modules/wiser-analytics/wiser-rollup.scheduler.ts` — Implemented `WiserRollupScheduler` modeled after `WalletHoldSweeper` with configurable `intervalMs`, idempotent `start()`/`stop()` with in-flight drain, and `runRollupPass(now?)`.
- `src/modules/wiser-analytics/index.ts` — Exported the public module facade (`wiserRollupService`, `WiserRollupScheduler`, `dailyAnalyticsRepository`, UTC helpers, and public types).

### Worker & Configuration Wiring
- `src/platform/config/env.ts` & `.env.example` — Added `WISER_ROLLUP_INTERVAL_MS` (default `3_600_000` ms, min `1000`, max `86_400_000`).
- `src/worker.ts` — Wired `WiserRollupScheduler` into worker startup and graceful `SIGINT`/`SIGTERM` shutdown, and extended the `"order.created"` outbox handler to self-heal `daily_analytics` via `wiserRollupService.handleOrderCreatedForHistoricalSelfHeal` when `completedAt` falls on a completed past UTC day.

### Tests
- `tests/unit/wiser-analytics/wiser-rollup.service.test.ts` — 9 unit tests covering UTC date utilities, current/future UTC day rejection, multi-branch & KWD minor-unit rollup mapping, empty-day handling, per-merchant error isolation, historical self-heal triggering, and date-range validation.
- `tests/unit/wiser-analytics/wiser-rollup.scheduler.test.ts` — 2 unit tests covering periodic execution, in-flight drain on `stop()`, and error resilience.
- `tests/integration/wiser-analytics/wiser-rollup.integration.test.ts` — 5 integration tests against live MongoDB 8 Replica Set (`rs0`) verifying multi-branch rollups, cross-branch deduplicated repeat customers, anonymous orders, voided/refunded exclusions, ledger-exact loyalty figures, idempotent re-runs, stale branch cleanup, multi-day backfill, tenant isolation, `OutboxRunner` historical self-heal, and `.explain("executionStats")` `IXSCAN` (zero `COLLSCAN`) on `orders`, `ledger_entries`, and `daily_analytics`.
- `tests/unit/platform/env.test.ts`, `tests/unit/orders/order.service.test.ts`, `tests/unit/wallet-ledger/ledger.service.test.ts` — Updated mocks and env expectations for the new facade methods and `WISER_ROLLUP_INTERVAL_MS`.

## Automated Verification

| Check | Command | Result |
| :--- | :--- | :--- |
| Formatting | `npm run format:check` | Passed (0 issues) |
| Linter (incl. Modular Monolith boundaries) | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Check | `npm run typecheck` (`tsc --noEmit`) | Passed (0 errors) |
| Full Test Suite (Unit + Integration) | `npm test` (`vitest run`) | Passed — **26/26** files, **132/132** tests (**0 failed, 0 skipped**) |
| T006 Integration Suite (post-format verification) | `npx vitest run tests/integration/wiser-analytics` | Passed — **1/1** file, **5/5** tests (**0 skipped**) |

## Live HTTP Verification

N/A — no HTTP endpoints were added or modified in `T006` (Wiser Partner Analytics HTTP API endpoints are scoped to `T007`).

## Notable Details & Deviations

- Zero unapproved deviations from `docs/engineering/tasks/T006/task.md`, `architecture.md`, `database.md`, `P005`, or approved ADRs.
- Added `deleteStaleBranchRollups` during `rollupMerchantDay` so re-running a rollup after all orders for a branch on a past UTC day are voided/refunded cleanly removes obsolete branch-level `daily_analytics` rows while preserving the zeroed merchant-level (`branchId: null`) row.
