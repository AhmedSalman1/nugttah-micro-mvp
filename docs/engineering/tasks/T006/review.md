# T006 Code Review

- **Task:** `T006` — Wiser Daily UTC Rollups, Read Facades & Background Worker (`wiser-analytics` — Part 1)
- **Branch:** `feat/T006-wiser-daily-rollups`
- **Specification:** [`docs/engineering/tasks/T006/task.md`](./task.md)
- **Implementation Summary:** [`docs/engineering/tasks/T006/implementation.md`](./implementation.md)
- **Review Rubric:** [`docs/engineering/architecture.md`](../../architecture.md), [`docs/engineering/database.md`](../../database.md), TypeScript/Vitest standards, and Nugttah's bilingual envelope (`A002`)

---

## Findings & Resolutions

### Blocking

None.

All acceptance criteria (`AC1`–`AC9`), Modular Monolith boundaries (zero deep cross-module imports enforced by ESLint, framework-agnostic `wiser-rollup.service.ts` with zero `express` imports, strict DAG with `ordersFacade` and `walletLedgerFacade`), tenant isolation (mandatory `merchantId` filter on every read, write, delete, and aggregation `$match`), exact integer minor-unit math (`SAR`/`KWD`/`AED` with zero floating-point money arithmetic and non-negative integer validators), `daily_analytics` unique ESR index `{ merchantId: 1, dateUtc: 1, branchId: 1 }` with `autoIndex: false` in production and zero TTL indexes, bilingual `AppError` messages (`A002`), and strict TypeScript/test hygiene (0 `any`, 0 `@ts-ignore`/`@ts-expect-error`, 0 skipped tests) are satisfied.

---

### Minor

#### `M1` — Raw `dailyAnalyticsRepository` Exported on Public Module Facade (`index.ts`)
- **File:** `src/modules/wiser-analytics/index.ts:32`
- **Rule / Reference:** `docs/engineering/architecture.md` §3.3 Rule 2 ("Every module exposes its public contract (router registration + explicitly exported service facade methods and public types) exclusively through `src/modules/<module>/index.ts`") and consistency with `orders/index.ts`, `wallet-ledger/index.ts`, and `pos-sync/index.ts`.
- **Impact:** Exporting the raw `dailyAnalyticsRepository` (including write/delete methods `upsertDailyRollup` and `deleteStaleBranchRollups`) on the public module facade leaked persistence-layer details across module boundaries.
- **Resolution:** **Resolved** — Removed `dailyAnalyticsRepository` and `UpsertDailyAnalyticsInput` from `src/modules/wiser-analytics/index.ts` and updated `tests/integration/wiser-analytics/wiser-rollup.integration.test.ts` to import `dailyAnalyticsRepository` directly from `daily-analytics.repository.js`.

#### `M2` — Incomplete `explain("executionStats")` Verification (Missing `totalDocsExamined` & Zero-Blocking-`SORT` Assertions)
- **File:** `tests/integration/wiser-analytics/wiser-rollup.integration.test.ts:26-29, 822-861`
- **Rule / Reference:** `docs/engineering/database.md` §4.2 Rule 3 (mandatory `.explain("executionStats")` asserting `IXSCAN`, zero unintended `COLLSCAN`, and bounded `totalDocsExamined`) & `A004` (consistent with `T005` `M3`).
- **Impact:** `explainUsesIndexScanWithoutCollscan` only verified `"IXSCAN"` and `!"COLLSCAN"`, without asserting bounded `executionStats.totalDocsExamined` against decoy documents or verifying zero blocking in-memory `SORT` stages on `daily_analytics` `.sort({ dateUtc: 1 })` queries.
- **Resolution:** **Resolved** — Seeded decoy `orders`, `ledger_entries`, and `daily_analytics` documents for Merchant B and another UTC date, added `extractTotalDocsExamined` asserting exact bounded `totalDocsExamined` (`1`, `1`, `1`, `2`, `1`) across all five explain checks, and added `explainUsesIndexScanWithoutBlockingSort` asserting zero blocking `"SORT"` stage on both `daily_analytics` date-range queries.

#### `M3` — `cashbackIssuedMinor` Clamped to `0` Inside `ledger.repository.ts` Without Preserving Raw `cashbackEarnMinor`
- **File:** `src/modules/wallet-ledger/ledger.repository.ts:220-224`
- **Rule / Reference:** `docs/prds/P005-wiser-merchant-analytics.md` Rule 4 & AC3 (accurate monetary reporting matching ledger entries) & `docs/engineering/database.md` §2.
- **Impact:** Clamping `cashbackIssuedMinor` to `0` inside `ledger.repository.ts` hid the raw `cashbackEarnMinor` and unclamped net when a negative `reconciliation_adjustment` exceeded `cashback_earn`.
- **Resolution:** **Resolved** — Added raw `cashbackEarnMinor` to `WiserLoyaltyLedgerAggregationRecord`, returned the unclamped `cashbackIssuedMinor` (`cashbackEarnMinor + reconciliationAdjustmentMinor`) from `ledger.repository.ts`, moved `Math.max(0, ...)` clamping to the `daily_analytics` persistence boundary in `wiser-rollup.service.ts`, and added a unit test in `tests/unit/wiser-analytics/wiser-rollup.service.test.ts` verifying negative net clamping.

---

### Nit

#### `N1` — Non-Deterministic Item Name Selection When Merging `itemStats` Across Branches
- **File:** `src/modules/orders/order.repository.ts:219, 378`
- **Rule / Reference:** Deterministic aggregation output (`P005` Menu Engineering).
- **Impact:** Overwriting `existingMerchantItem.name` while iterating `branchItemStats` in descending `grossRevenueMinor` order caused the lowest-revenue branch's item name to win.
- **Resolution:** **Resolved** — Removed the overwrite on `existingMerchantItem.name` in `src/modules/orders/order.repository.ts` so the highest-revenue branch's item name is preserved deterministically.

#### `N2` — `worker.ts` Narrows `job.payload["completedAt"]` to `string` Only
- **File:** `src/worker.ts:34-35`
- **Rule / Reference:** Defensive typing / consistency with `OrderCreatedRollupTriggerInput` (`Date | string | null | undefined`).
- **Impact:** Narrowing `completedAtRaw` to `string` only silently discarded `Date` instances even though `handleOrderCreatedForHistoricalSelfHeal` supports both `string` and `Date`.
- **Resolution:** **Resolved** — Updated `src/worker.ts` to accept both `string` and `Date` instances (`typeof completedAtRaw === "string" || completedAtRaw instanceof Date ? completedAtRaw : null`).

---

## Final Re-Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Formatting | `npm run format:check` | Passed (0 issues) |
| Linting & Boundaries | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Check | `npm run typecheck` | Passed (`tsc --noEmit`, 0 errors) |
| Production Build | `npm run build` | Passed (`dist/` emitted cleanly) |
| Full Test Suite | `npm test` | **Passed (26/26 files, 133/133 tests, 0 failed, 0 skipped)** |

## Sign-Off

Zero unresolved `Blocking`, `Minor`, or `Nit` findings remain (`M1`–`M3`, `N1`–`N2` all resolved). Ready to run **`finalize-task`** for `T006`.
