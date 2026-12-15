# T007: Wiser Partner Analytics HTTP API & Hybrid Query Service (`wiser-analytics` — Part 2)

## What

Implement the Partner-facing HTTP reporting API and hybrid historical + live query service for the **`wiser-analytics`** module (`src/modules/wiser-analytics/`), exposing the three core MVP Wiser views (**Business Health Summary**, **Menu Engineering**, and **Loyalty ROI**) under `/api/v1/partner/wiser`.

This task completes the second half of `wiser-analytics` explicitly deferred from `T006` under the Scope Gate.

### Deliverables
- **Platform Tenant & Partner Auth Support (`src/platform/auth/auth.types.ts`, `src/platform/auth/partner-auth.middleware.ts`, `src/platform/tenant/tenant.repository.ts`):**
  - Extend `AuthenticatedPartner` with optional `currency?: SupportedCurrency` and populate it in `partnerAuthMiddleware` from the resolved active `merchant` document when `role === "merchant_partner"` (avoiding an extra merchant lookup per Wiser request).
  - Add `findActiveBranchById(merchantId, branchId, session?)` to `tenantRepository` to validate optional `branchId` filters strictly within the authenticated merchant's tenant boundary (`404` if not found, inactive, or belonging to another merchant).
- **Wiser Analytics Query & HTTP Layer (`src/modules/wiser-analytics/`):**
  - `src/modules/wiser-analytics/wiser.schema.ts` — Zod 4 query schemas and inferred TypeScript DTOs:
    - `wiserBaseQuerySchema`: required `startDate` and `endDate` (`YYYY-MM-DD` valid UTC calendar dates, `startDate <= endDate`, max span `366` days inclusive), and optional `branchId` (valid 24-hex MongoDB ObjectId string).
    - `wiserMenuEngineeringQuerySchema`: extends `wiserBaseQuerySchema` with optional `limit` (coerced integer, min `1`, max `50`, default `10`).
  - `src/modules/wiser-analytics/wiser.service.ts` — Framework-agnostic hybrid reporting service (zero `express` imports) implementing:
    - Date-range partitioning relative to `now` (UTC):
      - **Historical completed UTC days** (`[startDate, min(endDate, yesterdayUtc)]`): served strictly from pre-aggregated `daily_analytics` via `dailyAnalyticsRepository.findByDateRange({ merchantId, startDateUtc, endDateUtc, branchId: branchId ?? null })` — never scanning raw `orders` or `ledger_entries` for past completed days (`P005` Rule 3).
      - **Current in-progress UTC day** (when `startDate <= todayUtc <= endDate`): runs bounded live aggregations for `[todayStartUtc, todayEndUtc)` via `ordersFacade.aggregateOrdersForWiser(...)` (and `walletLedgerFacade.aggregateLoyaltyLedgerForWiser(...)` for merchant-wide Loyalty ROI), then merges live today metrics with historical `daily_analytics` rollups in exact integer minor units.
      - **Future-only ranges** (`startDate > todayUtc`): returns zeroed metrics without querying `orders` or `ledger_entries`.
    - Three core report methods:
      1. `getBusinessHealthSummary(input)` — computes `orderCount`, `grossSalesMinor`, `netPaidMinor`, `averageOrderValueMinor` (`orderCount === 0 ? 0 : Math.round(grossSalesMinor / orderCount)` via integer-safe division), `uniqueCustomersCount`, `repeatCustomersCount`, `repeatCustomerRatePct` (rounded to 2 decimal places; `0` when `uniqueCustomersCount === 0`), and `dataSources` (`{ historicalDaysCount, includesLiveTodayUtc }`). Multi-day `uniqueCustomersCount` and `repeatCustomersCount` are summed from daily `daily_analytics` buckets + live today-UTC counts to strictly guarantee zero historical `orders` scans.
      2. `getMenuEngineering(input)` — merges per-item `itemStats` (`externalItemId`, `name: { en, ar }`, `unitsSold`, `grossRevenueMinor`) across historical `daily_analytics` rows + live today-UTC orders, and produces four ranked arrays capped at `limit` (default `10`, max `50`):
         - `topByRevenue` (desc `grossRevenueMinor`, tie-break desc `unitsSold`, asc `externalItemId`)
         - `bottomByRevenue` (asc `grossRevenueMinor`, tie-break asc `unitsSold`, asc `externalItemId`)
         - `topByUnitsSold` (desc `unitsSold`, tie-break desc `grossRevenueMinor`, asc `externalItemId`)
         - `bottomByUnitsSold` (asc `unitsSold`, tie-break asc `grossRevenueMinor`, asc `externalItemId`)
      3. `getLoyaltyRoi(input)` — computes exact `grossSalesMinor`, `cashbackIssuedMinor`, `cashbackRedeemedMinor`, `redemptionRatePct` (`cashbackIssuedMinor === 0 ? 0 : round2((cashbackRedeemedMinor / cashbackIssuedMinor) * 100)`), and `loyaltyCostPct` (`grossSalesMinor === 0 ? 0 : round2((cashbackIssuedMinor / grossSalesMinor) * 100)`). Uses ledger-exact totals (`daily_analytics` `branchId: null` + live `walletLedgerFacade.aggregateLoyaltyLedgerForWiser`) for merchant-wide queries and branch-attributed closed-order totals when filtered by a specific `branchId`.
  - `src/modules/wiser-analytics/wiser.controller.ts` — Express 5 controller extracting validated query DTOs and authenticated `req.partner` (`merchantId`, `currency`), calling `wiserService`, attaching decimal currency representations via `fromMinorUnits(..., currency)` alongside exact integer `*Minor` fields, and sending Nugttah's bilingual envelope `{ statusCode: 200, message: { en, ar }, data }`.
  - `src/modules/wiser-analytics/wiser.routes.ts` — Express 5 router (`createWiserRouter`) wiring `partnerAuthMiddleware`, `requirePartnerRole("merchant_partner")`, `createMerchantRateLimiter()`, `validate({ query })`, and controller handlers.
  - `src/modules/wiser-analytics/index.ts` — Export `createWiserRouter`, `CreateWiserRouterOptions`, `wiserService`, `createWiserService`, and public Wiser report DTO types alongside existing `T006` rollup exports.
- **App Wiring (`src/app.ts`):**
  - Mount `createWiserRouter(options.wiserRouterOptions)` at `/api/v1/partner/wiser` and add `wiserRouterOptions?: CreateWiserRouterOptions` to `CreateAppOptions`.

### Explicitly Out of Scope
- **Daily POS Reconciliation (`T008`):** `src/modules/reconciliation/`, 2-step daily POS audit, and operator-approved `order-update` adjustments.
- **Historical Rollup Engine & Worker (`T006` — already completed):** `daily-analytics.model.ts`, `daily-analytics.repository.ts`, `wiser-rollup.service.ts`, `wiser-rollup.scheduler.ts`, and `src/worker.ts` wiring.
- On-demand HTTP rollup trigger endpoints (rollups remain worker/scheduler-driven per `T006` and `A008`).
- `ops_operator` cross-merchant Wiser access (Wiser routes are strictly scoped to `merchant_partner`).
- Partner Portal frontend UI, CSV/PDF export, or full RBAC/login management.

---

## Why

Merchants need fast, accurate, tenant-isolated reporting on sales health, menu item performance, and loyalty ROI without impacting peak-hour POS throughput ([P005](../../../prds/P005-wiser-merchant-analytics.md)). With the `daily_analytics` pre-aggregation pipeline and cross-module read facades already built in `T006`, `T007` delivers the Partner-authenticated HTTP surface (`Authorization: Bearer <partnerApiKey>`, isolated from `x-pos-token` per [A010](../../../adrs/A010-authentication-boundary.md)) that seamlessly blends pre-aggregated historical UTC days with bounded live current-day data.

### Governing Documents
- **PRDs:**
  - [P001 — Merchant Isolation, Bilingual Messaging & Currency Precision](../../../prds/P001-merchant-isolation-and-currency.md)
  - [P005 — Wiser Merchant Analytics & Menu Engineering](../../../prds/P005-wiser-merchant-analytics.md)
- **ADRs:**
  - [A002 — HTTP Framework & Validation (Express 5 + Zod 4 + Bilingual Envelope)](../../../adrs/A002-http-and-validation.md)
  - [A004 — MongoDB Multi-Tenant Indexing, Aggregations & Query-Plan Verification](../../../adrs/A004-mongodb-data-modeling-and-performance.md)
  - [A005 — Modular Monolith Architecture](../../../adrs/A005-architecture-style.md)
  - [A006 — Money Precision, Append-Only Double-Entry Ledger & Wallet Hold](../../../adrs/A006-money-ledger-and-wallet-hold.md)
  - [A007 — Idempotency, Rate Limiting & Menu Sync](../../../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)
  - [A010 — Authentication Boundary (`x-pos-token` vs Partner Auth)](../../../adrs/A010-authentication-boundary.md)
  - [A011 — Test Framework & MongoDB Integration Test Strategy](../../../adrs/A011-test-framework-and-integration-strategy.md)
- **Engineering Specs:**
  - [architecture.md](../../architecture.md) (§2.3, §3.1–§3.4, §4)
  - [database.md](../../database.md) (§2, §4.1–§4.2)

---

## How

### 1. Modular Monolith Boundaries & Public Facades (`architecture.md` §3.3)
- `src/modules/wiser-analytics/` imports **only** from:
  - `src/platform/*` (`auth`, `errors`, `http`, `logging`, `money`, `tenant`)
  - `src/modules/orders/index.ts` (`ordersFacade.aggregateOrdersForWiser`)
  - `src/modules/wallet-ledger/index.ts` (`walletLedgerFacade.aggregateLoyaltyLedgerForWiser`)
- Zero deep cross-module imports and zero mutations to `orders`, `wallets`, or `ledger_entries` (enforced by ESLint `no-restricted-imports`).

### 2. Layer Breakdown
| File | Responsibility |
| :--- | :--- |
| `src/platform/auth/auth.types.ts` & `partner-auth.middleware.ts` | Add `currency?: SupportedCurrency` to `AuthenticatedPartner` and populate it on `merchant_partner` auth from the active `MerchantDocument`. |
| `src/platform/tenant/tenant.repository.ts` | Add `findActiveBranchById(merchantId, branchId, session?)` for tenant-scoped branch filter validation. |
| `src/modules/wiser-analytics/wiser.schema.ts` | Zod 4 query validation schemas (`wiserBaseQuerySchema`, `wiserMenuEngineeringQuerySchema`) enforcing valid `YYYY-MM-DD` calendar dates, `startDate <= endDate`, max span `366` days, valid ObjectId `branchId`, and `limit` (`1..50`, default `10`). |
| `src/modules/wiser-analytics/wiser.service.ts` | Pure framework-agnostic hybrid query service (`getBusinessHealthSummary`, `getMenuEngineering`, `getLoyaltyRoi`). Validates optional `branchId` ownership, splits `[startDate, endDate]` into historical completed UTC days (`daily_analytics`) and optional live current UTC day (`ordersFacade` / `walletLedgerFacade`), merges exact integer minor units, and computes AOV, item rankings, and 2-decimal percentages safely. |
| `src/modules/wiser-analytics/wiser.controller.ts` | Extracts validated query DTOs and `req.partner`, invokes `wiserService`, pairs every `*Minor` field with its decimal equivalent via `fromMinorUnits(minor, currency)`, and sends Nugttah's bilingual envelope (`200`). |
| `src/modules/wiser-analytics/wiser.routes.ts` | Wires `GET /business-health`, `GET /menu-engineering`, and `GET /loyalty-roi` behind `partnerAuthMiddleware`, `requirePartnerRole("merchant_partner")`, `merchantRateLimiter`, and `validate({ query })`. |
| `src/modules/wiser-analytics/index.ts` | Public facade exporting `createWiserRouter`, `CreateWiserRouterOptions`, `wiserService`, `createWiserService`, and public report DTO types alongside existing `T006` exports. |
| `src/app.ts` | Mounts `createWiserRouter(options.wiserRouterOptions)` under `/api/v1/partner/wiser`. |

### 3. Database Queries, Indexes & Performance (`database.md` §4.1)
- **No new collections or indexes required** — reuses the ESR indexes established in `T004`–`T006`:
  - `daily_analytics`: `{ merchantId: 1, dateUtc: 1, branchId: 1 }` (unique) — serves historical completed UTC days.
  - `orders`: `{ merchantId: 1, completedAt: -1, branchId: 1 }` and `{ merchantId: 1, branchId: 1, completedAt: -1 }` — serves bounded live current UTC day only.
  - `ledger_entries`: `{ merchantId: 1, accountType: 1, createdAt: -1 }` — serves bounded live current UTC day Loyalty ROI only.
- **No multi-document write transactions:** All Wiser HTTP endpoints are strictly read-only.

### 4. Test Plan (`Vitest 3` + `Supertest 7` + MongoDB 8 Replica Set `rs0`)
- **Unit Tests (`tests/unit/wiser-analytics/wiser.service.test.ts`):**
  - Historical-only date range (reads `daily_analytics` only; verifies `ordersFacade` and `walletLedgerFacade` are NOT called).
  - Today-UTC-only date range (reads live facades only; verifies `dailyAnalyticsRepository` is NOT called).
  - Hybrid date range spanning completed past UTC days + current UTC day (merges rollups + live totals accurately).
  - Future-only date range returns zeroed metrics cleanly without scanning `orders` or `ledger_entries`.
  - Zero-division guards (`orderCount === 0`, `grossSalesMinor === 0`, `uniqueCustomersCount === 0`, `cashbackIssuedMinor === 0`).
  - Exact minor-unit precision and decimal conversion across `SAR` (2 decimals), `KWD` (3 decimals), and `AED` (2 decimals).
  - Menu Engineering merging across multiple days + live today (same `externalItemId` summed accurately, deterministic tie-breaking across all 4 arrays `topByRevenue`, `bottomByRevenue`, `topByUnitsSold`, `bottomByUnitsSold`, and `limit` capping).
  - Branch filter validation throwing `404` when `branchId` is not found or does not belong to `merchantId`.
- **Integration Tests (`tests/integration/wiser-analytics/wiser.api.test.ts`):**
  - End-to-end Supertest HTTP tests against live MongoDB 8 Replica Set (`rs0`) for all 3 endpoints:
    - Auth boundary (`A010`): rejects missing/invalid Bearer token (`401`), rejects `x-pos-token` on Partner routes (`401`), rejects `ops_operator` token (`403`), enforces merchant rate limiting (`429` + `Retry-After`).
    - Validation (`400`): invalid `YYYY-MM-DD`, impossible calendar date (`2026-02-30`), `startDate > endDate`, invalid ObjectId `branchId`, `limit < 1` or `limit > 50`, date span `> 366` days.
    - Branch not found / cross-tenant `branchId` (`404`).
    - Multi-tenant isolation (`P005` AC6): Merchant A's Partner API key never sees Merchant B's orders, rollups, or ledger entries.
    - Hybrid accuracy (`P005` AC1–AC5): seeds historical `daily_analytics` via `wiserRollupService.rollupMerchantDay` + live today-UTC `orders`/`ledger_entries` across 2 branches (including `KWD` 3-decimal verification), and asserts exact Business Health, Menu Engineering, and Loyalty ROI outputs both merchant-wide and branch-filtered.

---

## API

Mounted under `/api/v1/partner/wiser` in `src/app.ts`.

### Shared Middleware & Security
- **Auth:** `partnerAuthMiddleware` (`Authorization: Bearer <partnerApiKey>`) + `requirePartnerRole("merchant_partner")`. `x-pos-token` is strictly rejected (`401`); `ops_operator` is rejected (`403`).
- **Rate Limit:** `createMerchantRateLimiter()` (120 req/min per merchant; `429` with `Retry-After` header).
- **Response Envelope:** `{ statusCode, message: { en, ar }, data }` ([A002](../../../adrs/A002-http-and-validation.md)).

### Common Query Parameters
- `startDate` (`string`, required): UTC date `YYYY-MM-DD` (inclusive).
- `endDate` (`string`, required): UTC date `YYYY-MM-DD` (inclusive, `>= startDate`, max 366-day inclusive span).
- `branchId` (`string`, optional): 24-hex MongoDB ObjectId of an active branch owned by the authenticated merchant.

### Endpoints

#### 1. `GET /api/v1/partner/wiser/business-health`
- **Query:** `startDate`, `endDate`, `branchId?`
- **200 Response `data`:**
  ```json
  {
    "period": { "startDate": "2026-12-01", "endDate": "2026-12-15" },
    "branchId": null,
    "currency": "SAR",
    "orderCount": 120,
    "grossSalesMinor": 1500000,
    "grossSales": 15000,
    "netPaidMinor": 1420000,
    "netPaid": 14200,
    "averageOrderValueMinor": 12500,
    "averageOrderValue": 125,
    "uniqueCustomersCount": 85,
    "repeatCustomersCount": 30,
    "repeatCustomerRatePct": 35.29,
    "dataSources": {
      "historicalDaysCount": 14,
      "includesLiveTodayUtc": true
    }
  }
  ```

#### 2. `GET /api/v1/partner/wiser/menu-engineering`
- **Query:** `startDate`, `endDate`, `branchId?`, `limit?` (integer `1..50`, default `10`)
- **200 Response `data`:**
  ```json
  {
    "period": { "startDate": "2026-12-01", "endDate": "2026-12-15" },
    "branchId": null,
    "currency": "SAR",
    "limit": 10,
    "totalDistinctItems": 24,
    "topByRevenue": [
      {
        "externalItemId": "ITEM-101",
        "name": { "en": "Chicken Shawarma", "ar": "شاورما دجاج" },
        "unitsSold": 140,
        "grossRevenueMinor": 350000,
        "grossRevenue": 3500
      }
    ],
    "bottomByRevenue": [],
    "topByUnitsSold": [],
    "bottomByUnitsSold": [],
    "dataSources": {
      "historicalDaysCount": 14,
      "includesLiveTodayUtc": true
    }
  }
  ```

#### 3. `GET /api/v1/partner/wiser/loyalty-roi`
- **Query:** `startDate`, `endDate`, `branchId?`
- **200 Response `data`:**
  ```json
  {
    "period": { "startDate": "2026-12-01", "endDate": "2026-12-15" },
    "branchId": null,
    "currency": "SAR",
    "grossSalesMinor": 1500000,
    "grossSales": 15000,
    "cashbackIssuedMinor": 71000,
    "cashbackIssued": 710,
    "cashbackRedeemedMinor": 35500,
    "cashbackRedeemed": 355,
    "redemptionRatePct": 50,
    "loyaltyCostPct": 4.73,
    "dataSources": {
      "historicalDaysCount": 14,
      "includesLiveTodayUtc": true
    }
  }
  ```

### Status Codes
- `200` — Report generated successfully.
- `400` — Invalid query parameters (`startDate`/`endDate` format or calendar validity, `startDate > endDate`, span `> 366` days, invalid ObjectId `branchId`, invalid `limit`).
- `401` — Missing or invalid Partner Bearer token (including attempts using `x-pos-token`).
- `403` — Authenticated partner is not a `merchant_partner` (e.g., `ops_operator`).
- `404` — Specified `branchId` does not exist, is inactive, or belongs to another merchant.
- `429` — Merchant rate limit exceeded.

---

## Acceptance Criteria

- **AC1:** `GET /api/v1/partner/wiser/business-health` returns accurate `orderCount`, `grossSalesMinor`/`grossSales`, `netPaidMinor`/`netPaid`, `averageOrderValueMinor`/`averageOrderValue`, `uniqueCustomersCount`, `repeatCustomersCount`, and `repeatCustomerRatePct` matching `daily_analytics` and live today-UTC `orders` for the requested UTC period and optional `branchId` (`P005` AC1).
- **AC2:** `GET /api/v1/partner/wiser/menu-engineering` returns `topByRevenue`, `bottomByRevenue`, `topByUnitsSold`, and `bottomByUnitsSold` (capped at `limit`, default `10`, max `50`), accurately merging historical `daily_analytics.itemStats` with live today-UTC order line items (`P005` AC2).
- **AC3:** `GET /api/v1/partner/wiser/loyalty-roi` returns exact `grossSalesMinor`/`grossSales`, `cashbackIssuedMinor`/`cashbackIssued`, `cashbackRedeemedMinor`/`cashbackRedeemed`, `redemptionRatePct`, and `loyaltyCostPct` matching `ledger_entries` (for merchant-wide queries) and branch-attributed closed orders (for branch-filtered queries) (`P005` AC3).
- **AC4:** Hybrid date ranges spanning historical completed UTC days and the current UTC day combine `daily_analytics` rollups with bounded live today-UTC aggregations accurately, while historical-only queries read exclusively from `daily_analytics` without scanning `orders` or `ledger_entries` (`P005` AC4).
- **AC5:** Filtering by `branchId` returns metrics strictly for that branch and returns `404` if the branch does not exist, is inactive, or belongs to another merchant; omitting `branchId` aggregates across all of the merchant's branches (`P005` AC5).
- **AC6:** Strict tenant & auth isolation: Merchant A can never view Merchant B's analytics (`P005` AC6), POS `x-pos-token` credentials are rejected with `401`, and `ops_operator` tokens are rejected with `403` on all `/api/v1/partner/wiser/*` routes (`A010`).
- **AC7:** All monetary calculations use exact integer minor units (`SAR`, `KWD`, `AED`) with zero floating-point drift, return both `*Minor` and decimal currency fields, round percentages to 2 decimal places (`0` on zero denominator), and use Nugttah's bilingual `{ statusCode, message: { en, ar }, data }` envelope.
- **AC8:** Modular Monolith boundaries hold with zero deep cross-module imports (verified by ESLint), and `typecheck`, `lint`, unit tests, and MongoDB Replica Set integration tests all pass.

---

## Open Questions

None.
