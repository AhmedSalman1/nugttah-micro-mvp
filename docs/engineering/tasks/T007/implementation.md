# T007 Implementation Summary: Wiser Partner Analytics HTTP API & Hybrid Query Service

- **Task:** `T007` (`docs/engineering/tasks/T007/task.md`)
- **Branch:** `feat/T007-wiser-partner-analytics-api`

## Files Created & Modified

### Platform Layer (`src/platform/`)
- `src/platform/auth/auth.types.ts` — Added optional `currency?: SupportedCurrency` to `AuthenticatedPartner`.
- `src/platform/auth/partner-auth.middleware.ts` — Populated `req.partner.currency` from the authenticated active `MerchantDocument` for `merchant_partner` requests.
- `src/platform/tenant/tenant.repository.ts` — Added `findActiveBranchById(merchantId, branchId, session?)` for tenant-scoped branch filter validation.

### Wiser Analytics Module (`src/modules/wiser-analytics/`)
- `src/modules/wiser-analytics/wiser.schema.ts` — Created Zod 4 query schemas (`wiserBaseQuerySchema`, `wiserMenuEngineeringQuerySchema`) validating UTC `YYYY-MM-DD` calendar dates, `startDate <= endDate`, max 366-day inclusive span, optional 24-hex ObjectId `branchId`, and `limit` (`1..50`, default `10`).
- `src/modules/wiser-analytics/wiser.service.ts` — Created framework-agnostic hybrid reporting service (`getBusinessHealthSummary`, `getMenuEngineering`, `getLoyaltyRoi`) partitioning UTC date ranges into historical completed days (`daily_analytics` only) and bounded live current UTC day (`ordersFacade` + `walletLedgerFacade`), with integer-safe minor-unit arithmetic and BigInt-backed half-up AOV and 2-decimal percentage rounding.
- `src/modules/wiser-analytics/wiser.controller.ts` — Created Express 5 controller pairing exact integer `*Minor` values with decimal currency values via `fromMinorUnits(..., currency)` inside Nugttah's bilingual `{ statusCode, message: { en, ar }, data }` envelope.
- `src/modules/wiser-analytics/wiser.routes.ts` — Created `createWiserRouter` wiring `GET /business-health`, `GET /menu-engineering`, and `GET /loyalty-roi` behind `partnerAuthMiddleware`, `requirePartnerRole("merchant_partner")`, `createMerchantRateLimiter()`, and `validate({ query })`.
- `src/modules/wiser-analytics/index.ts` — Exported `createWiserRouter`, `CreateWiserRouterOptions`, `wiserService`, `createWiserService`, and public Wiser report DTO types alongside existing `T006` exports.

### App Wiring
- `src/app.ts` — Mounted `createWiserRouter(options.wiserRouterOptions)` at `/api/v1/partner/wiser` and added `wiserRouterOptions` to `CreateAppOptions`.

### Tests
- `tests/unit/wiser-analytics/wiser.service.test.ts` — Added 10 unit tests covering schema validation, historical-only, today-only, hybrid, and future-only partitioning, zero-division guards, SAR/KWD/AED precision, Menu Engineering merging/tie-breaking/limit capping, and branch filter `404` / branch-scoped Loyalty ROI behavior.
- `tests/integration/wiser-analytics/wiser.api.test.ts` — Added 3 integration test suites against MongoDB 8 Replica Set (`rs0`) verifying auth boundaries (`401`/`403`), merchant rate limiting (`429` + `Retry-After`), query validation (`400`), unknown/inactive/cross-tenant branch rejection (`404`), multi-tenant isolation, hybrid rollup + live accuracy across 2 branches, and `KWD` 3-decimal formatting.
- `tests/integration/auth.integration.test.ts` — Updated `merchant_partner` auth assertion to include the new `currency` field.

## Automated Checks Executed
- `npm run lint` (`eslint .`) — **0 errors, 0 warnings** (Modular Monolith boundary rules verified).
- `npm run typecheck` (`tsc --noEmit`) — **0 errors**.
- `npm test` (`vitest run`) — **28 test files passed, 146 tests passed, 0 failed, 0 skipped**.

## Live HTTP Verification
Verified against a live Express 5 server connected to the local MongoDB 8 Replica Set (`rs0`) with seeded historical `daily_analytics` rollups + live today-UTC orders and ledger entries:
- `GET /api/v1/partner/wiser/business-health` (valid `merchant_partner` Bearer token) → `200` (bilingual envelope, merged historical + live totals).
- `GET /api/v1/partner/wiser/menu-engineering?limit=5` → `200` (bilingual envelope, merged item rankings).
- `GET /api/v1/partner/wiser/loyalty-roi` → `200` (bilingual envelope, ledger-exact hybrid loyalty ROI).
- `GET /api/v1/partner/wiser/business-health?startDate=2026-02-30&...` → `400` (calendar validation failure).
- `GET /api/v1/partner/wiser/business-health` with `x-pos-token` → `401` (auth boundary enforced).
- `GET /api/v1/partner/wiser/loyalty-roi` with `ops_operator` Bearer token → `403` (role boundary enforced).
- `GET /api/v1/partner/wiser/business-health` with unknown `branchId` → `404` (tenant-scoped branch check).

## Deviations
None.
