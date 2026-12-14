# T003 Code Review

- **Task:** `T003` — POS Menu Synchronization Module (`pos-sync` / `menu-push`)
- **Branch:** `feat/T003-pos-menu-sync`
- **Specification:** [`docs/engineering/tasks/T003/task.md`](./task.md)
- **Implementation Summary:** [`docs/engineering/tasks/T003/implementation.md`](./implementation.md)
- **Review Rubric:** [`docs/engineering/architecture.md`](../../architecture.md), [`docs/engineering/database.md`](../../database.md), TypeScript/Vitest standards, and Nugttah's bilingual envelope (`A002`)

---

## Findings & Resolutions

### Blocking

None.

All acceptance criteria (`AC1`–`AC9`), Modular Monolith boundaries (public `index.ts` facade only, zero cross-module imports, framework-agnostic service, controller free of model/repository imports), ESR index definitions with `autoIndex: false` in production and zero TTL indexes, exact minor-unit integer arithmetic (`SAR`/`KWD`/`AED`) with decimal conversion strictly at the HTTP boundary, tenant isolation via `posAuthMiddleware` (`req.merchant`), bilingual response envelopes (`A002`), and strict TypeScript/test hygiene (0 `any`, 0 `@ts-ignore`/`@ts-expect-error`, 0 skipped tests) are satisfied.

---

### Minor

#### `M1` — Double-Counting in Sync Audit When a Brand-New Item Is Pushed With `isDeleted: true`
- **File:** `src/modules/pos-sync/menu-sync.service.ts:193-195`
- **Rule / Reference:** `docs/prds/P002-menu-sync.md` Rule 7 (Sync Auditability); `docs/engineering/tasks/T003/task.md` §2
- **Impact:** `createdCount` was computed as `activeResult.upsertedCount + softDeletedResult.upsertedCount`, while `softDeletedCount` was `softDeletedItems.length`, double-counting a brand-new item pushed with `isDeleted: true`.
- **Resolution:** **Resolved** — Made audit counts mutually exclusive (`createdCount = activeResult.upsertedCount`, `updatedCount = activeResult.matchedCount`, `softDeletedCount = softDeletedItems.length`) and added a unit test in `tests/unit/pos-sync/menu-sync.service.test.ts` verifying zero double-counting.

#### `M2` — Active Catalog `.explain("executionStats")` Test Omits `.sort({ externalItemId: 1 })` and `totalDocsExamined` Assertion
- **File:** `tests/integration/menu-sync.integration.test.ts:576-589` (compared with `src/modules/pos-sync/menu-item.repository.ts:119-126`)
- **Rule / Reference:** `docs/engineering/database.md` §4.2 #3 (mandatory query-plan verification asserting `IXSCAN`, zero unintended `COLLSCAN`, and bounded `totalDocsExamined`)
- **Impact:** The AC8 explain check did not include `.sort({ externalItemId: 1 })` matching `menuItemRepository.findActiveByBranch`, nor did it assert bounded `executionStats.totalDocsExamined`.
- **Resolution:** **Resolved** — Updated the AC8 active-catalog explain check in `tests/integration/menu-sync.integration.test.ts` to include `.sort({ externalItemId: 1 })` and asserted exact bounded `executionStats.totalDocsExamined` across all three explain queries (`1`, `2`, and `1`).

#### `M3` — Missing Concurrent `menu-push` Idempotency Test & `E11000` Upsert-Race Retry
- **File:** `src/modules/pos-sync/menu-item.repository.ts:101-104` and `tests/integration/menu-sync.integration.test.ts:338-368`
- **Rule / Reference:** `docs/engineering/tasks/T003/task.md` §3 ("Re-pushing the same branch menu sequentially or concurrently is idempotent and produces zero duplicate `menu_items` documents"); `docs/prds/P002-menu-sync.md` AC4
- **Impact:** AC4 previously tested only sequential duplicate pushes; concurrent `updateOne(..., { upsert: true })` calls for brand-new items can trigger a MongoDB `E11000` race error.
- **Resolution:** **Resolved** — Added a single-retry guard for duplicate-key `E11000` `MongoBulkWriteError` races in `menuItemRepository.bulkUpsertItems` and added a parallel `Promise.all` concurrent-push test to AC4 in `tests/integration/menu-sync.integration.test.ts`.

#### `M4` — Missing Unit Test Coverage for `getActiveBranchMenu`
- **File:** `tests/unit/pos-sync/menu-sync.service.test.ts` (compared with `docs/engineering/tasks/T003/task.md` §4)
- **Rule / Reference:** `docs/engineering/tasks/T003/task.md` §4 (Test Plan)
- **Impact:** `menuSyncService.getActiveBranchMenu` lacked direct unit test coverage.
- **Resolution:** **Resolved** — Added unit tests in `tests/unit/pos-sync/menu-sync.service.test.ts` covering `getActiveBranchMenu` (`404` unknown branch and active catalog mapping).

---

### Nit

#### `N1` — Integration Test Assertion Query Omits `merchantId` Filter
- **File:** `tests/integration/menu-sync.integration.test.ts:464`
- **Rule / Reference:** `docs/engineering/database.md` §4 (tenant-scoped query hygiene)
- **Impact:** `MenuItemModel.findOne({ externalItemId: "ITEM-KWD-1" })` omitted `merchantId`.
- **Resolution:** **Resolved** — Added `merchantId: merchantKwdId` to the KWD assertion query.

#### `N2` — Global `express.json({ limit: "5mb" })` Applies to All Routes
- **File:** `src/app.ts:28`
- **Rule / Reference:** `docs/engineering/tasks/T003/task.md` Deliverables ("Raise JSON body limit to `5mb` (or configure `5mb` for POS routes)")
- **Impact:** Global `5mb` body limit applies to all routes (explicitly allowed by `task.md`).
- **Resolution:** **Accepted as-is** per user decision.

#### `N3` — Zod 4 `issue.path` Formatting Consistency
- **File:** `src/modules/pos-sync/menu-sync.service.ts:111`
- **Rule / Reference:** Consistency with `src/platform/errors/error-handler.middleware.ts:51`
- **Impact:** Used `issue.path.join(".")` instead of `issue.path.map(String).join(".")`.
- **Resolution:** **Resolved** — Updated to `issue.path.map(String).join(".")`.

---

## Final Re-Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Formatting | `npm run format:check` | Passed (0 issues) |
| Linting & Boundaries | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Check | `npm run typecheck` | Passed (0 errors) |
| Production Build | `npm run build` | Passed (`dist/` emitted cleanly) |
| T003 Unit & Integration Tests | `npm test` (`pos-sync` suites) | **Passed (3/3 T003 files, 17/17 T003 tests, 0 failed, 0 skipped)** |
| Full Suite (`npm test`) | `npm test` | **14/16 files passed (59/63 tests, 0 skipped)** — 4 failures in `T001`/`T002` ACID transaction tests (`Transaction numbers are only allowed on a replica set member or mongos`) because Docker Desktop is currently stopped and local `localhost:27017` is running standalone `mongod` without replica set `rs0`. |

## Sign-Off

Zero unresolved `Blocking`, `Minor`, or `Nit` findings remain (`M1`–`M4`, `N1`, `N3` resolved; `N2` accepted as-is). Start MongoDB Replica Set `rs0` (`docker compose up -d mongo mongo-init`) and re-run `npm test` (confirming 16/16 files, 63/63 tests green) during **`finalize-task`** for `T003`.
