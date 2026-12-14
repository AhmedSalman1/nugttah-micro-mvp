# T003 Implementation Summary: POS Menu Synchronization Module (`pos-sync` / `menu-push`)

- **Task Reference:** `T003` ([task.md](./task.md))
- **Feature Branch:** `feat/T003-pos-menu-sync`

## Files Created / Modified

### Domain Module (`src/modules/pos-sync/`)
- `src/modules/pos-sync/menu-item.model.ts` — `menu_items` Mongoose 8 schema, TypeScript document interfaces, embedded `category` and bounded `modifierGroups`, `autoIndex: process.env.NODE_ENV !== "production"`, and ESR indexes (`{ merchantId: 1, branchId: 1, externalItemId: 1 }` unique; `{ merchantId: 1, branchId: 1, isDeleted: 1 }`).
- `src/modules/pos-sync/menu-sync-audit.model.ts` — `menu_sync_audits` Mongoose 8 schema with bounded `rejectedItems` summary and ESR index (`{ merchantId: 1, branchId: 1, completedAt: -1 }`).
- `src/modules/pos-sync/menu-item.repository.ts` — Tenant-scoped repository with chunked unordered `bulkWrite` (`500` ops/chunk, `ordered: false`), active branch catalog reads (`isDeleted: false`), and audit persistence with optional `ClientSession` support.
- `src/modules/pos-sync/menu-sync.schema.ts` — Zod 4 schemas for top-level `menu-push` envelope (`1..5000` items), `externalBranchId` route params, and currency-aware item/modifier validation converting decimals directly into exact integer minor units (`SAR`/`AED`: 2 decimals, `KWD`: 3 decimals).
- `src/modules/pos-sync/menu-sync.service.ts` — Framework-agnostic domain service resolving active merchant branches, performing all-or-nothing batch validation (persisting rejected audit summary capped at 100 entries before throwing `400`), last-write-wins deduplication within a batch, explicit soft-delete/reactivation, chunked upserts, and audit logging.
- `src/modules/pos-sync/menu-sync.controller.ts` — Express 5 controller reading `req.merchant`, converting internal minor units back to decimal currency values via `fromMinorUnits` on catalog reads, and returning Nugttah's bilingual `{ statusCode, message: { en, ar }, data }` envelope.
- `src/modules/pos-sync/menu-sync.routes.ts` — Express 5 router wiring `posAuthMiddleware`, `createMerchantRateLimiter`, Zod `validate(...)`, and controller handlers for `POST /menu-push` and `GET /branches/:externalBranchId/menu`.
- `src/modules/pos-sync/index.ts` — Public module facade exporting `createPosSyncRouter` and public DTO types (`MenuSyncSummary`, `MenuItemPublicDto`, `MenuModifierGroupPublicDto`, `MenuModifierOptionPublicDto`).

### App Wiring
- `src/app.ts` — Mounted `createPosSyncRouter()` under `/api/v1/pos` and raised JSON body limit to `5mb` to support 1,000+ item menu payloads.

### Tests
- `tests/unit/pos-sync/menu-sync.schema.test.ts` — Unit tests for top-level schemas, `SAR`/`AED`/`KWD` minor-unit conversions, negative prices, over-precision rejection, and modifier bounds.
- `tests/unit/pos-sync/menu-sync.service.test.ts` — Unit tests for 404 unknown branch handling, all-or-nothing validation rejection + 100-entry audit cap, last-write-wins deduplication, and exact count calculations.
- `tests/integration/menu-sync.integration.test.ts` — Integration tests against MongoDB 8 Replica Set (`rs0`) verifying AC1–AC8: create/update minor units & decimal GET formatting, omitted items untouched, explicit soft-delete & reactivation, idempotency, branch & merchant isolation, all-or-nothing validation & KWD 3-decimal precision, 1,000-item bulk push, auth (`401`)/inactive branch (`404`)/rate-limit (`429` + `Retry-After`), and `.explain("executionStats")` `IXSCAN` (zero `COLLSCAN`).

## Automated Checks Executed

| Check | Command | Result |
| :--- | :--- | :--- |
| Format check | `npm run format:check` | Passed (0 issues) |
| Lint & boundary rules | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript strict check | `npm run typecheck` | Passed (0 errors) |
| Production build | `npm run build` | Passed (0 errors) |
| Full test suite | `npm test` | **16 test files, 61 tests passed, 0 failed, 0 skipped** |

## Live HTTP Verification

Verified against the local Express 5 server (`tsx src/server.ts`) connected to local MongoDB 8 Replica Set (`rs0`) with seeded merchant `Riyadh Roasters Cafe` (`SAR`, branch `BR-RUH-01`):

1. `POST /api/v1/pos/menu-push` (missing `x-pos-token`) → `401` bilingual envelope.
2. `POST /api/v1/pos/menu-push` (unknown `externalBranchId: "BR-UNKNOWN"`) → `404` bilingual envelope.
3. `POST /api/v1/pos/menu-push` (invalid SAR 3-decimal price `18.123`) → `400` bilingual envelope with `auditId`, `rejectedCount: 1`, and zero menu writes.
4. `POST /api/v1/pos/menu-push` (2 valid items: `22.50` SAR, `28.00` SAR) → `200` (`createdCount: 2`, `updatedCount: 0`, `softDeletedCount: 0`).
5. `GET /api/v1/pos/branches/BR-RUH-01/menu` → `200` (`itemCount: 2`, decimal prices `22.5` and `28`).
6. `POST /api/v1/pos/menu-push` (explicit `isDeleted: true` on `LIVE-CAKE`) → `200` (`softDeletedCount: 1`).
7. `GET /api/v1/pos/branches/BR-RUH-01/menu` → `200` (`itemCount: 1`, `LIVE-LATTE` active and untouched).

## Implementation Notes & Deviations

- **Zero unapproved deviations** from `task.md`, `architecture.md`, `database.md`, PRDs (`P001`, `P002`), and ADRs (`A002`–`A007`, `A009`–`A011`).
- Active (`isDeleted: false`) and soft-deleted (`isDeleted: true`) upserts in a deduplicated batch are executed in separate unordered `bulkWrite` batches so `createdCount`, `updatedCount`, and `softDeletedCount` are always exact without ambiguity.
