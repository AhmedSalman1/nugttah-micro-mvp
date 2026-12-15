# T007 Code Review: Wiser Partner Analytics HTTP API & Hybrid Query Service

- **Task:** `T007` (`docs/engineering/tasks/T007/task.md`)
- **Branch:** `feat/T007-wiser-partner-analytics-api` (uncommitted working tree diff against `main` @ `d3c34d1`)
- **Reviewed Against:** `docs/engineering/tasks/T007/task.md`, `docs/engineering/architecture.md`, `docs/engineering/database.md`, Nugttah Bilingual Envelope (`A002`), and TypeScript/Vitest standards

---

## Summary of Compliance Checks

- **Strict TypeScript & Test Hygiene:** `strict: true` clean (`tsc --noEmit` 0 errors), zero `any` / `@ts-ignore` / `@ts-expect-error`, DTOs inferred via Zod 4 `z.infer`, zero skipped tests (`0` `.skip`/`.todo`/`xit`/`xdescribe`).
- **Modular Monolith & Layering (`architecture.md` §3):** Strict downward flow (`wiser.routes.ts` → auth/role/rate-limit/validate → `wiser.controller.ts` → `wiser.service.ts` → `dailyAnalyticsRepository` / `tenantRepository` / public facades `ordersFacade` & `walletLedgerFacade`). Zero `express` imports in `wiser.service.ts`; zero Mongoose/repository imports in `wiser.controller.ts`; ESLint boundary checks pass with 0 errors.
- **Auth & Tenant Isolation (`A010`, `P001`, `P005`):** Enforces `partnerAuthMiddleware` + `requirePartnerRole("merchant_partner")`, rejects `x-pos-token` (`401`) and `ops_operator` (`403`), scopes every read (`findActiveBranchById`, `findByDateRange`, `aggregateOrdersForWiser`, `aggregateLoyaltyLedgerForWiser`) to `req.partner.merchantId`, and never reads `merchantId` from `req.query` or `req.body`.
- **Database & Financial Safety (`database.md`, `A006`):** Reuses ESR indexes from `T004`–`T006`; zero floating-point money arithmetic (BigInt half-up rounding for AOV and 2-decimal percentages); decimal conversion via `fromMinorUnits` strictly at the HTTP controller boundary; read-only endpoints (no multi-doc write transactions required).
- **Bilingual Envelope (`A002`):** All success (`200`) and error (`400`, `401`, `403`, `404`, `429`) responses conform to `{ statusCode, message: { en, ar }, data }`.

---

## Findings

### Blocking

None.

---

### Minor

#### M1 — Validate date range before DB branch lookup and guard non-ObjectId `branchId` in `wiser.service.ts`
- **Location:** `src/modules/wiser-analytics/wiser.service.ts:237-265`, `src/modules/wiser-analytics/wiser.service.ts:330-336`, `src/modules/wiser-analytics/wiser.service.ts:426-432`
- **Rule / Reference:** `architecture.md` §3.2 (domain service invariants independent of HTTP middleware)
- **Impact:**
  1. `assertValidBranchIfProvided` runs before `partitionDateRange`, so direct (non-HTTP) service callers with an invalid date range (`startDate > endDate` or span `> 366` days) and a `branchId` execute an unnecessary MongoDB query before failing with `400`.
  2. If a direct service caller passes a malformed `branchId` string (not a 24-hex ObjectId), `BranchModel.findOne({ _id: branchId, ... })` throws an unhandled Mongoose `CastError` (`500`) instead of a clean `AppError` (`400`/`404`). (HTTP callers are currently shielded by Zod validation in `wiser.schema.ts`.)
- **Recommended Fix:** Call `partitionDateRange(...)` before `assertValidBranchIfProvided(...)`, and guard `branchId` with `/^[0-9a-fA-F]{24}$/` (or `Types.ObjectId.isValid`) in `assertValidBranchIfProvided` so malformed IDs fail cleanly without a Mongoose `CastError`.
- **Status:** Resolved — `partitionDateRange` now executes before `assertValidBranchIfProvided`, and `assertValidBranchIfProvided` validates `OBJECT_ID_HEX_REGEX` before querying MongoDB (`tests/unit/wiser-analytics/wiser.service.test.ts` updated with assertions).

#### M2 — Tighten `limit` query coercion in `wiser.schema.ts`
- **Location:** `src/modules/wiser-analytics/wiser.schema.ts:71-78`
- **Rule / Reference:** `A002` (strict Zod 4 request validation)
- **Impact:** `z.coerce.number()` accepts non-standard numeric strings on HTTP query params such as `?limit=1e1` (`10`) or `?limit=0x10` (`16`), and coerces booleans (`limit: true` → `1`) if invoked programmatically.
- **Recommended Fix:** Restrict string inputs to strict base-10 digits (`/^\d+$/` after trimming) before converting to integer (while still allowing integer numbers for direct schema calls), so inputs like `1e1` or `0x10` return `400`.
- **Status:** Resolved — `menuLimitField` now restricts string inputs to `/^\d+$/` and rejects scientific notation, hex literals, and non-numeric primitives (`tests/unit/wiser-analytics/wiser.service.test.ts` updated with assertions).

#### M3 — Potential UTC midnight flakiness in `wiser.api.test.ts` hybrid integration test
- **Location:** `tests/integration/wiser-analytics/wiser.api.test.ts:314-318`, `tests/integration/wiser-analytics/wiser.api.test.ts:579`
- **Rule / Reference:** `A011` (deterministic integration tests)
- **Impact:** The test captures `const now = new Date()` to compute `todayUtc` and `yesterdayUtc` for seeding, but mounts `createApp({ logger: silentLogger })` using the default `wiserService` which calls `new Date()` at request time. If the test crosses a UTC midnight boundary during execution, the seeded dates and service `todayUtc` will diverge and flake.
- **Recommended Fix:** Pass `wiserRouterOptions: { wiserService: createWiserService({ now: () => now }) }` to `createApp(...)` in the hybrid accuracy test so both seeding and query partitioning use the exact same clock.
- **Status:** Resolved — injected `createWiserService({ now: () => now })` into `createApp` for the hybrid accuracy integration test.

---

### Nit

#### N1 — Deduplicate `MS_PER_UTC_DAY` and UTC calendar date validation within `wiser-analytics`
- **Location:** `src/modules/wiser-analytics/wiser.schema.ts:5,10-22`, `src/modules/wiser-analytics/wiser.service.ts:26`, `src/modules/wiser-analytics/wiser-rollup.service.ts:22,119-136`
- **Rule / Reference:** Maintainability / DRY within a single module
- **Impact:** `MS_PER_UTC_DAY` is declared in three files and `isValidUtcCalendarDate` repeats the `YYYY-MM-DD` round-trip check already implemented in `parseUtcDate`.
- **Recommended Fix:** Export `MS_PER_UTC_DAY` (and optionally an `isValidUtcDateString` helper) from `wiser-rollup.service.ts` or a shared module-internal UTC date helper.
- **Status:** Resolved — exported `MS_PER_UTC_DAY` and `isValidUtcCalendarDate` from `daily-analytics.model.ts` (preserving strict downward intra-module dependencies) and reused them across `wiser.schema.ts`, `wiser.service.ts`, and `wiser-rollup.service.ts`.

#### N2 — Extract shared historical + live orders loader in `wiser.service.ts`
- **Location:** `src/modules/wiser-analytics/wiser.service.ts:266-286`, `src/modules/wiser-analytics/wiser.service.ts:337-357`
- **Rule / Reference:** Maintainability / readability
- **Impact:** `getBusinessHealthSummary` and `getMenuEngineering` contain identical `Promise.all([dailyAnalyticsRepo.findByDateRange(...), orders.aggregateOrdersForWiser(...)])` blocks.
- **Recommended Fix:** Extract a small private helper `loadHistoricalAndLiveOrders(merchantId, branchId, partition)` inside `createWiserService`.
- **Status:** Resolved — extracted `loadHistoricalAndLiveOrders` in `createWiserService` and reused it in `getBusinessHealthSummary` and `getMenuEngineering`.

---

## Automated Verification

### Pre-Fix
- `npm run lint` (`eslint .`) — **Passed** (0 errors, 0 warnings)
- `npm run typecheck` (`tsc --noEmit`) — **Passed** (0 errors)
- `npm test` (`vitest run`) — **Passed** (28 test files, 146 tests passed, 0 failed, 0 skipped)

### Post-Fix Re-Verification
- `npm run lint` (`eslint .`) — **Passed** (0 errors, 0 warnings)
- `npm run typecheck` (`tsc --noEmit`) — **Passed** (0 errors)
- `npm test` (`vitest run`) — **Passed** (28 test files, 146 tests passed, 0 failed, 0 skipped)
