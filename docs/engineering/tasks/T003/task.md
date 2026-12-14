# T003: POS Menu Synchronization Module (`pos-sync` / `menu-push`)

## What

Implement the first domain module in the Nugttah Micro-MVP Modular Monolith — **`pos-sync`** (`src/modules/pos-sync/`) — providing branch-scoped, upsert-only POS menu synchronization (`POST /api/v1/pos/menu-push`) and active branch catalog retrieval (`GET /api/v1/pos/branches/:externalBranchId/menu`), with explicit soft-deletion (`isDeleted`), exact GCC minor-unit price storage (`SAR`/`KWD`/`AED`), bounded POS modifier groups, sync audit logging (`menu_sync_audits`), and full multi-tenant isolation.

### Deliverables
- **Domain Module (`src/modules/pos-sync/`):**
  - `src/modules/pos-sync/index.ts` — Public module facade exporting the Express router (`createPosSyncRouter`) and public types (`MenuSyncSummary`, `MenuItemPublicDto`), enforcing zero deep cross-module imports per `architecture.md` §3.3.
  - `src/modules/pos-sync/menu-item.model.ts` — `menu_items` Mongoose 8 schema, TypeScript document interface, and ESR indexes matching `database.md` §2 & §4.1.
  - `src/modules/pos-sync/menu-sync-audit.model.ts` — `menu_sync_audits` Mongoose 8 schema, TypeScript document interface, and ESR index matching `database.md` §2 & §4.1.
  - `src/modules/pos-sync/menu-item.repository.ts` — Tenant-scoped Mongoose repository encapsulating chunked `bulkWrite` (`ordered: false`) upserts, active branch catalog reads (`isDeleted: false`), and `menu_sync_audits` persistence (accepting optional `session?: ClientSession`).
  - `src/modules/pos-sync/menu-sync.schema.ts` — Zod 4 schemas and inferred DTOs for `menu-push` top-level envelope validation, per-item currency-aware validation (bilingual names, category metadata, non-negative decimal prices validated against merchant currency precision, optional bounded `modifierGroups`, explicit `isDeleted`), and `GET /branches/:externalBranchId/menu` params validation.
  - `src/modules/pos-sync/menu-sync.service.ts` — Framework-agnostic domain service resolving the authenticated merchant's branch, running all-or-nothing per-item validation (recording rejected audit summary before throwing `400`), converting decimal prices to exact integer minor units (`toMinorUnits`), executing chunked upsert-only `bulkWrite`, and writing `menu_sync_audits`.
  - `src/modules/pos-sync/menu-sync.controller.ts` — Express 5 controller extracting `req.merchant` (never trusting `merchantId` from request body), updating `AsyncLocalStorage` correlation context with `branchId`, invoking `menuSyncService`, converting minor units back to decimal currency values (`fromMinorUnits`) on catalog reads, and returning Nugttah's bilingual envelope.
  - `src/modules/pos-sync/menu-sync.routes.ts` — Express 5 router wiring `posAuthMiddleware`, merchant-level rate limiting (`createMerchantRateLimiter`), Zod validation middleware, and controller handlers.
- **App Wiring (`src/app.ts`):**
  - Mount `createPosSyncRouter()` under `/api/v1/pos`.
  - Raise JSON body limit to `5mb` (or configure `5mb` for POS routes) so large 1,000+ item menu payloads are accepted cleanly (`P002` Rule 6).

### Explicitly Out of Scope
- Other domain modules (`orders`, `wallet-ledger`, `wiser-analytics`, `reconciliation`).
- Automatic deactivation or deletion of items omitted from a `menu-push` payload (strictly forbidden by `P002` Rule 4 and `A007`).
- Live third-party POS webhooks (Foodics/Marn) or unauthenticated customer-facing menu discovery APIs.

---

## Why

Merchants manage their catalog, prices, categories, and item availability inside their POS system. Building `pos-sync` first establishes the branch-scoped menu catalog with zero cross-module dependencies (leaf node in the Modular Monolith DAG in `architecture.md` §3.3), prevents large menu pushes from timing out during peak hours via unordered chunked `bulkWrite`, protects historical orders and Wiser Menu Engineering analytics via explicit soft-delete only, and enforces strict multi-tenant & GCC currency precision guarantees.

### Governing Documents
- **PRDs:**
  - [P001 — Merchant Isolation, Bilingual Messaging & Currency Precision](../../../prds/P001-merchant-isolation-and-currency.md)
  - [P002 — POS Menu Synchronization (`menu-push`)](../../../prds/P002-menu-sync.md)
- **ADRs:**
  - [A002 — HTTP Framework, Validation & Response Envelope (Express 5 + Zod 4)](../../../adrs/A002-http-and-validation.md)
  - [A003 — Database & ODM (MongoDB 8 Replica Set + Mongoose 8)](../../../adrs/A003-database-and-odm.md)
  - [A004 — MongoDB Multi-Tenant Indexing, Aggregations & Query-Plan Verification](../../../adrs/A004-mongodb-data-modeling-and-performance.md)
  - [A005 — Modular Monolith Architecture](../../../adrs/A005-architecture-style.md)
  - [A006 — Money Precision, Ledger & Wallet Hold](../../../adrs/A006-money-ledger-and-wallet-hold.md)
  - [A007 — Idempotency, Voucher Rate Limiting & Upsert-Only Menu Sync](../../../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)
  - [A009 — Structured Logging & Safe Data Correction](../../../adrs/A009-observability-and-safe-data-correction.md)
  - [A010 — Authentication Boundary (`x-pos-token` vs Partner Auth)](../../../adrs/A010-authentication-boundary.md)
  - [A011 — Test Framework & MongoDB Integration Test Strategy](../../../adrs/A011-test-framework-and-integration-strategy.md)
- **Engineering Docs:** [architecture.md](../../architecture.md), [database.md](../../database.md)

---

## How

### 1. Modular Monolith & Facade Contract
- `pos-sync` has **zero** imports from other domain modules (`orders`, `wallet-ledger`, `wiser-analytics`, `reconciliation`) and imports shared primitives strictly from `src/platform/`.
- `src/modules/pos-sync/index.ts` exports:
  - `createPosSyncRouter()` (Express `Router`)
  - Public DTO/result types (`MenuSyncSummary`, `MenuItemPublicDto`)
- Intra-module dependencies follow `architecture.md` §3.2 strictly downward:
  `menu-sync.routes.ts` → `menu-sync.schema.ts` / `menu-sync.controller.ts` → `menu-sync.service.ts` → `menu-item.repository.ts` → `menu-item.model.ts` & `menu-sync-audit.model.ts`.

### 2. Layer Breakdown
- **Models (`menu-item.model.ts`, `menu-sync-audit.model.ts`):**
  - `menu_items` (`MenuItemModel`) matching `database.md` §2 & §4.1:
    - Fields: `merchantId` (`ObjectId`, required), `branchId` (`ObjectId`, required), `externalItemId` (`string`, required, trimmed), `category: { externalCategoryId, name: { en, ar } }`, `name: { en, ar }`, `priceMinor` (`number`, integer `>= 0`), `currency` (`"SAR" | "KWD" | "AED"`), `modifierGroups` (bounded embedded array: `{ externalGroupId, name: { en, ar }, minSelections, maxSelections, options: [{ externalOptionId, name: { en, ar }, priceMinor, isAvailable }] }`), `isAvailable` (`boolean`, default `true`), `isDeleted` (`boolean`, default `false`), `deletedAt` (`Date | null`, default `null`), timestamps (`createdAt`, `updatedAt`).
    - Indexes (`autoIndex: process.env.NODE_ENV !== "production"`):
      - `{ merchantId: 1, branchId: 1, externalItemId: 1 }` (`unique: true`)
      - `{ merchantId: 1, branchId: 1, isDeleted: 1 }`
  - `menu_sync_audits` (`MenuSyncAuditModel`) matching `database.md` §2 & §4.1:
    - Fields: `merchantId` (`ObjectId`, required), `branchId` (`ObjectId`, required), `requestId` (`string`, required), `createdCount` (`number`), `updatedCount` (`number`), `softDeletedCount` (`number`), `rejectedCount` (`number`), `rejectedItems` (bounded array capped at `100` entries: `{ index, externalItemId?, reason }`), `completedAt` (`Date`, UTC).
    - Index:
      - `{ merchantId: 1, branchId: 1, completedAt: -1 }`
- **Schemas (`menu-sync.schema.ts`):**
  - Top-level `menuPushBodySchema` (validated in middleware): `externalBranchId` (non-empty trimmed string) and `items` (non-empty array of `1..5000` raw entries).
  - Per-item currency-aware validator (`createMenuPushItemSchema(currency)`): validates `externalItemId` (non-empty trimmed string), bilingual `name: { en, ar }` (non-empty strings), `category: { externalCategoryId, name: { en, ar } }`, `price` via `createCurrencyAmountSchema(currency)` (non-negative decimal converted immediately into exact integer `priceMinor`), optional `isAvailable` (default `true`), optional `isDeleted` (boolean, default `false`), optional bounded `modifierGroups` (max `20` groups per item, max `50` options per group, `minSelections >= 0`, `maxSelections >= minSelections`, option `price` via `createCurrencyAmountSchema(currency)`).
  - Route params schema `branchMenuParamsSchema`: `externalBranchId` (non-empty trimmed string).
- **Service (`menu-sync.service.ts`):**
  - Framework-agnostic (zero `express` imports).
  - **Branch Resolution:** Calls `tenantRepository.findActiveBranchByExternalId(merchantId, externalBranchId)`. Throws `AppError.notFound` (`404` bilingual) if the branch does not exist, is inactive, or belongs to a different merchant. Calls `updateCorrelationContext({ branchId })`.
  - **All-or-Nothing Batch Validation (`400 Bad Request`):**
    - Validates every entry in `items[]` using `createMenuPushItemSchema(merchant.currency)`.
    - If **any** item fails validation, collects all failures (recording total `rejectedCount` and bounding `rejectedItems` to the first `100` entries), persists a `menu_sync_audits` document (`createdCount: 0, updatedCount: 0, softDeletedCount: 0, rejectedCount, rejectedItems, completedAt: now`), and throws `AppError.badRequest` (`400` bilingual envelope with `{ auditId, rejectedCount, rejectedItems }` in `data`) — performing **zero** writes to `menu_items`.
  - **Deduplication & Soft-Delete Semantics:**
    - If the same `externalItemId` appears multiple times in one valid request batch, last-write-wins deterministically before building `bulkWrite` ops.
    - When `isDeleted === true`: sets `isDeleted: true`, `deletedAt: now`, and updates item fields.
    - When `isDeleted === false` or omitted: sets `isDeleted: false`, `deletedAt: null` (reactivating a previously soft-deleted item if re-pushed).
    - Items absent from `items[]` are **never** modified or deactivated (`P002` Rule 4).
  - **Chunked Unordered `bulkWrite`:**
    - Splits upsert operations into chunks of `500` ops and executes `MenuItemModel.bulkWrite(chunk, { ordered: false })` keyed by `{ merchantId, branchId, externalItemId }`.
    - Tracks exact `createdCount` (total `upsertedCount` across chunks), `softDeletedCount` (count of items in the deduplicated batch with `isDeleted: true`), and `updatedCount` (existing items updated with `isDeleted: false`).
  - **Audit Persistence:** Persists `menu_sync_audits` with `requestId` from `getCorrelationContext()`, counts, `rejectedCount: 0`, `rejectedItems: []`, and UTC `completedAt`.
  - **Branch Catalog Read (`getActiveBranchMenu`):** Resolves active branch (`404` if missing/cross-merchant) and returns active (`isDeleted: false`) menu items from `menuItemRepository.findActiveByBranch(merchantId, branchId)`.
- **Repository (`menu-item.repository.ts`):**
  - Every method requires `merchantId` as a mandatory parameter (`architecture.md` §3.2).
  - `bulkUpsertItems(merchantId, branchId, items, now, session?)`: executes chunked `MenuItemModel.bulkWrite(ops, { ordered: false, session })` and returns aggregate `{ upsertedCount, matchedCount, modifiedCount }`.
  - `findActiveByBranch(merchantId, branchId, session?)`: queries `{ merchantId, branchId, isDeleted: false }` sorted cleanly by `externalItemId` (leveraging `{ merchantId: 1, branchId: 1, isDeleted: 1 }`).
  - `createSyncAudit(input, session?)`: inserts into `menu_sync_audits`.
- **Controller & Routes (`menu-sync.controller.ts`, `menu-sync.routes.ts`):**
  - Middleware chain: `posAuthMiddleware` → `createMerchantRateLimiter()` → `validate(...)` → controller.
  - `GET /api/v1/pos/branches/:externalBranchId/menu` converts `priceMinor` and modifier option `priceMinor` back to decimal currency values via `fromMinorUnits(minor, currency)` at the HTTP boundary (`architecture.md` §3.2, `A006`).
  - Both endpoints return `200 OK` in Nugttah's bilingual envelope `{ statusCode: 200, message: { en, ar }, data }`.

### 3. Transaction & Concurrency Considerations
- `menu-push` intentionally does **not** wrap thousands of menu upserts in a single multi-document ACID transaction (avoiding WiredTiger cache pressure and lock contention during peak hours — `P002` Rule 6, `A007`). Instead, each `bulkWrite` chunk performs atomic per-document upserts keyed by `{ merchantId: 1, branchId: 1, externalItemId: 1 }` with `{ ordered: false }`, followed by persisting the `menu_sync_audits` document.
- Re-pushing the same branch menu sequentially or concurrently is idempotent and produces zero duplicate `menu_items` documents (`P002` AC4).

### 4. Test Plan (`Vitest 3` + `Supertest 7` + `explain("executionStats")`)
- **Unit Tests:**
  - `menu-sync.schema.test.ts`: valid bilingual items, modifier groups, `SAR`/`AED` (2 decimals) vs `KWD` (3 decimals) price conversion, rejection of negative prices, missing `externalItemId`, invalid `minSelections > maxSelections`, and over-precision amounts.
  - `menu-sync.service.test.ts`: chunking (`> 500` items), deduplication, explicit `isDeleted: true` vs reactivation when `isDeleted` is omitted/`false`, all-or-nothing rejection auditing, and exact `createdCount` / `updatedCount` / `softDeletedCount` math.
- **Integration Tests (against MongoDB 8 Replica Set `rs0`):**
  - `menu-sync.integration.test.ts`:
    - **AC1 (Create & Update):** Push new items, then push updated names/prices/categories/availability and verify both DB minor-unit storage and `GET /api/v1/pos/branches/:externalBranchId/menu` decimal formatting.
    - **AC2 (Omitted Items Untouched):** Push items A & B, then push only item B; verify item A remains active (`isDeleted: false`, `isAvailable: true`) and unmodified.
    - **AC3 (Explicit Soft-Delete & Reactivation):** Push item A with `isDeleted: true`; verify `isDeleted: true`, `deletedAt` set (UTC), document intact in MongoDB, and excluded from `GET .../menu`. Then re-push item A without `isDeleted` (and with `isDeleted: false`) and verify reactivation (`isDeleted: false, deletedAt: null`).
    - **AC4 (Idempotency):** Push the exact same branch menu twice; verify zero duplicate documents and identical catalog state.
    - **AC5 (Branch & Merchant Isolation):** Updating Branch 1 does not affect Branch 2 of the same merchant; Merchant A cannot push or read Merchant B's branches or items (`404`).
    - **AC6 (All-or-Nothing Validation & Currency Precision):** A batch containing 1 invalid item (negative price, missing `externalItemId`, or `10.123` for `SAR`) among valid items returns `400`, leaves `menu_items` completely untouched, and records a `menu_sync_audits` entry with `rejectedCount` and `rejectedItems`. Pushing `10.123` for a `KWD` merchant succeeds (`10123` fils).
    - **AC7 (Large Menu Resilience):** Push 1,000 items in a single `menu-push` request and assert `200`, exact persisted count (`1000`), and accurate `menu_sync_audits` summary.
    - **Auth & Rate Limit:** Missing/invalid `x-pos-token` returns `401`; unknown/inactive branch returns `404`; exceeding merchant rate limit returns `429` with `Retry-After` in bilingual envelope.
    - **Query-Plan Verification (`explain("executionStats")`):** Assert `IXSCAN` (zero `COLLSCAN`) on:
      - `menu_items` lookup by `{ merchantId, branchId, externalItemId }`
      - `menu_items` active catalog query by `{ merchantId, branchId, isDeleted: false }`
      - `menu_sync_audits` history query by `{ merchantId, branchId }` sorted by `{ completedAt: -1 }`
- **Zero skipped tests.**

---

## API

### 1. `POST /api/v1/pos/menu-push`
- **Auth:** `posAuthMiddleware` (`x-pos-token` header; SHA-256 + `crypto.timingSafeEqual`).
- **Rate Limit:** `createMerchantRateLimiter()` (per-merchant in-memory sliding window).
- **Required Headers:** `x-pos-token`, `Content-Type: application/json`.
- **Request Body (Zod 4):**
  ```json
  {
    "externalBranchId": "BR-RIYADH-01",
    "items": [
      {
        "externalItemId": "ITEM-BURGER-01",
        "category": {
          "externalCategoryId": "CAT-MAIN",
          "name": { "en": "Main Dishes", "ar": "الأطباق الرئيسية" }
        },
        "name": { "en": "Classic Burger", "ar": "برجر كلاسيك" },
        "price": 35.50,
        "isAvailable": true,
        "isDeleted": false,
        "modifierGroups": [
          {
            "externalGroupId": "MOD-CHEESE",
            "name": { "en": "Extra Cheese", "ar": "جبنة إضافية" },
            "minSelections": 0,
            "maxSelections": 1,
            "options": [
              {
                "externalOptionId": "OPT-CHEDDAR",
                "name": { "en": "Cheddar", "ar": "شيدر" },
                "price": 4.00,
                "isAvailable": true
              }
            ]
          }
        ]
      }
    ]
  }
  ```
- **Responses (Bilingual Envelope `{ statusCode, message: { en, ar }, data }`):**
  - **`200 OK`:**
    ```json
    {
      "statusCode": 200,
      "message": {
        "en": "Menu synchronized successfully",
        "ar": "تمت مزامنة القائمة بنجاح"
      },
      "data": {
        "auditId": "675...",
        "branchId": "675...",
        "externalBranchId": "BR-RIYADH-01",
        "currency": "SAR",
        "createdCount": 1,
        "updatedCount": 0,
        "softDeletedCount": 0,
        "rejectedCount": 0,
        "rejectedItems": [],
        "completedAt": "2026-12-14T00:00:00.000Z"
      }
    }
    ```
  - **`400 Bad Request`:** Top-level payload error or all-or-nothing item validation failure (zero writes to `menu_items`; includes `{ auditId, rejectedCount, rejectedItems }` when branch was resolved).
  - **`401 Unauthorized`:** Missing, invalid, expired-grace, or inactive merchant `x-pos-token`.
  - **`404 Not Found`:** `externalBranchId` not found or inactive for the authenticated merchant.
  - **`429 Too Many Requests`:** Merchant rate limit exceeded (with `Retry-After` header).

### 2. `GET /api/v1/pos/branches/:externalBranchId/menu`
- **Auth:** `posAuthMiddleware` (`x-pos-token` header).
- **Rate Limit:** `createMerchantRateLimiter()`.
- **Required Headers:** `x-pos-token`.
- **Responses (Bilingual Envelope `{ statusCode, message: { en, ar }, data }`):**
  - **`200 OK`:** Returns active (`isDeleted: false`) menu items for the branch with decimal `price` formatted via `fromMinorUnits` in the merchant's currency:
    ```json
    {
      "statusCode": 200,
      "message": {
        "en": "Branch menu retrieved successfully",
        "ar": "تم استرجاع قائمة الفرع بنجاح"
      },
      "data": {
        "branchId": "675...",
        "externalBranchId": "BR-RIYADH-01",
        "currency": "SAR",
        "itemCount": 1,
        "items": [
          {
            "externalItemId": "ITEM-BURGER-01",
            "category": {
              "externalCategoryId": "CAT-MAIN",
              "name": { "en": "Main Dishes", "ar": "الأطباق الرئيسية" }
            },
            "name": { "en": "Classic Burger", "ar": "برجر كلاسيك" },
            "price": 35.5,
            "currency": "SAR",
            "isAvailable": true,
            "modifierGroups": [
              {
                "externalGroupId": "MOD-CHEESE",
                "name": { "en": "Extra Cheese", "ar": "جبنة إضافية" },
                "minSelections": 0,
                "maxSelections": 1,
                "options": [
                  {
                    "externalOptionId": "OPT-CHEDDAR",
                    "name": { "en": "Cheddar", "ar": "شيدر" },
                    "price": 4,
                    "isAvailable": true
                  }
                ]
              }
            ],
            "updatedAt": "2026-12-14T00:00:00.000Z"
          }
        ]
      }
    }
    ```
  - **`400 Bad Request`:** Invalid `externalBranchId` route parameter.
  - **`401 Unauthorized`:** Invalid or missing `x-pos-token`.
  - **`404 Not Found`:** `externalBranchId` not found or inactive for the authenticated merchant.
  - **`429 Too Many Requests`:** Merchant rate limit exceeded (with `Retry-After` header).

---

## Acceptance Criteria

- **AC1:** `POST /api/v1/pos/menu-push` creates all new items and updates existing items matched by `(merchantId, branchId, externalItemId)` with prices stored as exact integer minor units (`SAR`/`KWD`/`AED`), and `GET /api/v1/pos/branches/:externalBranchId/menu` returns active items formatted back to decimal currency values.
- **AC2:** Previously synced active items for that branch that are omitted from a subsequent `menu-push` remain **active and unchanged**.
- **AC3:** Items explicitly sent with `isDeleted: true` are soft-deleted (`isDeleted: true`, `deletedAt` UTC) while remaining intact in MongoDB for historical orders and analytics; re-pushing them with `isDeleted: false` or omitted reactivates them (`isDeleted: false`, `deletedAt: null`).
- **AC4:** Pushing the same branch menu twice produces the exact same catalog state with **zero** duplicate `menu_items` documents.
- **AC5:** Updating Branch 1's menu does not alter Branch 2's menu within the same merchant, and Merchant A cannot view or modify Merchant B's branches or items (`404`).
- **AC6:** Any batch containing invalid item entries (negative prices, currency decimal precision overflow, missing `externalItemId`, invalid modifier bounds) is rejected all-or-nothing with `400 Bad Request` in the bilingual envelope, writes **zero** documents to `menu_items`, and persists a `menu_sync_audits` record with `rejectedCount` and bounded `rejectedItems`.
- **AC7:** A large menu push (1,000+ items) completes reliably via chunked unordered `bulkWrite` and persists an accurate `menu_sync_audits` record.
- **AC8:** `.explain("executionStats")` confirms `IXSCAN` (zero `COLLSCAN`) for `menu_items` upsert/active-catalog queries and `menu_sync_audits` history queries, with `autoIndex: false` in production.
- **AC9:** `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build`, and `npm test` all pass with **0 errors and 0 skipped tests**, and live HTTP verification against the running Express 5 server succeeds.

---

## Open Questions

None.
