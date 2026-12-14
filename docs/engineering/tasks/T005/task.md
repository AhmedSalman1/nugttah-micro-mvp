# T005: POS Order Sync & Loyalty Cashback Earn (`orders`)

## What

Implement the third domain module in the Nugttah Micro-MVP Modular Monolith — **`orders`** (`src/modules/orders/`) — providing atomic POS order ingestion (`POST /api/v1/pos/order-create`), database-enforced duplicate protection (`409 Conflict` per merchant), net-paid loyalty cashback calculation in exact GCC integer minor units (`SAR`/`KWD`/`AED`), cross-module transactional wallet/ledger crediting via `walletLedgerFacade`, transactional `outbox_jobs` emission, and read/status-update facade hooks for downstream `wiser-analytics` (`T006`) and `reconciliation` (`T007`).

### Deliverables
- **Domain Module (`src/modules/orders/`):**
  - `src/modules/orders/index.ts` — Public module facade exporting:
    - `createOrdersRouter(options?)` (Express 5 router for POS order ingestion)
    - `ordersFacade` (`readOrdersByDateRange(input, session?)`, `updateOrderStatus(input, session?)`) for downstream `wiser-analytics` (`T006`) and `reconciliation` (`T007`) without deep imports (`architecture.md` §3.3)
    - Public DTO/result types (`OrderCreateResult`, `OrderLineItemSnapshot`, `OrderRecordDto`, `ReadOrdersByDateRangeInput`, `UpdateOrderStatusInput`)
    - `ORDER_CREATED_OUTBOX_TYPE` (`"order.created"`) constant.
  - `src/modules/orders/order.model.ts` — `orders` Mongoose 8 schema, TypeScript document interface (`OrderDocument`), embedded receipt line-item snapshot sub-schema (`OrderItemSnapshot`), and ESR indexes matching `database.md` §2 & §4.1:
    - `{ merchantId: 1, externalOrderId: 1 }` (`unique: true`)
    - `{ merchantId: 1, completedAt: -1, branchId: 1 }`
    - `{ merchantId: 1, branchId: 1, completedAt: -1 }`
  - `src/modules/orders/order.repository.ts` — Tenant-scoped Mongoose repository (`createOrder`, `findByExternalOrderId`, `findByDateRange`, `updateStatusByExternalOrderId`) accepting optional `session?: ClientSession` on every method and requiring `merchantId` on every query.
  - `src/modules/orders/order.schema.ts` — Zod 4 request validation schemas and inferred DTOs for `POST /api/v1/pos/order-create` (branch reference, external order ID, optional E.164 `customerPhone`, bounded receipt `items[]` snapshot, decimal currency amounts converted to minor units against `req.merchant.currency`, optional `completedAt` ISO-8601 UTC timestamp).
  - `src/modules/orders/order.service.ts` — Framework-agnostic domain service (zero `express` imports) orchestrating:
    - Active branch resolution via `tenantRepository.findActiveBranchByExternalId`
    - Net-paid and cashback minor-unit computation (`calculateCashbackMinor(netPaidMinor, cashbackRateBps)`)
    - Multi-document MongoDB ACID transaction (`withTransactionRetry`, `snapshot`/`majority`) atomically:
      1. Inserting the `orders` document (`status: "closed"`)
      2. Calling `walletLedgerFacade.creditCashback(..., session)` when `customerPhone` is present and `cashbackEarnedMinor > 0`
      3. Enqueuing `order.created` in `outbox_jobs` via `outboxRepository.enqueue(..., session)`
    - Catching MongoDB duplicate key `E11000` on `{ merchantId, externalOrderId }` and throwing `AppError.conflict` (`409 Conflict`) while leaving `wallets`, `ledger_entries`, and `outbox_jobs` completely untouched.
    - Anonymous orders (`customerPhone` omitted/null) persist the order and enqueue `order.created` without creating a `wallets` or `ledger_entries` document (`P003` Rule 8).
  - `src/modules/orders/order.controller.ts` — Express 5 controller extracting `req.merchant` (never trusting `merchantId` from `req.body`), updating `AsyncLocalStorage` correlation context with `branchId`, invoking `orderService.createOrder`, converting internal minor units back to decimal currency values (`fromMinorUnits`) at the POS HTTP boundary, and returning Nugttah's bilingual envelope.
  - `src/modules/orders/order.routes.ts` — Express 5 router wiring `posAuthMiddleware`, `createMerchantRateLimiter`, Zod validation middleware, and `controller.createOrder` on `POST /order-create`.
- **App & Worker Wiring:**
  - `src/app.ts` — Mount `createOrdersRouter(options.ordersRouterOptions)` under `/api/v1/pos`.
  - `src/worker.ts` — Register a lightweight structured-logging handler for `"order.created"` on `OutboxRunner` so queued `order.created` events complete cleanly during `T005` instead of dead-lettering (to be replaced/extended by `wiser-analytics` in `T006`).

### Explicitly Out of Scope
- `wiser-analytics` module (`T006` — Wiser Business Health, Menu Engineering, Loyalty ROI, and daily UTC rollups).
- `reconciliation` module (`T007` — Daily POS reconciliation, discrepancy flagging, and operator-approved `order-update` adjustments).
- Live POS `order-update` / void / refund webhook endpoints (explicitly excluded from MVP per `architecture.md` §6 and `database.md` §6).
- Automatic confirmation of `wallet_holds` inside `order-create` (wallet holds are confirmed via `POST /api/v1/pos/wallet/holds/:holdId/confirm` from `T004`; `order-create` records `walletRedeemed` as a monetary deduction from the cashback earning base only).
- Cross-checking `items[].externalItemId` against `pos-sync` / `menu_items` (forbidden by the Modular Monolith DAG in `architecture.md` §3.3, where `orders` depends only on `wallet-ledger` and `src/platform/`).

---

## Why

Recording closed POS orders and awarding net-paid loyalty cashback is the core value loop connecting branch POS terminals to Nugttah's closed-loop customer wallets and downstream Wiser analytics. Over unreliable branch networks, POS terminals retry requests and submit concurrent orders; enforcing database-level uniqueness (`{ merchantId, externalOrderId }`) inside a multi-document ACID transaction (`snapshot` / `majority`) with `wallet-ledger` guarantees zero double-cashback, zero phantom credits on failed inserts, zero floating-point drift across GCC currencies (`SAR`, `KWD`, `AED`), and reliable outbox event delivery without adding latency or infrastructure beyond MongoDB 8.

### Governing Documents
- **PRDs:**
  - [P001 — Merchant Isolation, Bilingual Messaging & Currency Precision](../../../prds/P001-merchant-isolation-and-currency.md)
  - [P003 — POS Order Recording & Loyalty Earning (`order-create`)](../../../prds/P003-order-sync-and-loyalty-earn.md)
  - [P005 — Wiser Merchant Analytics & Menu Engineering](../../../prds/P005-wiser-merchant-analytics.md) *(downstream read contract)*
  - [P006 — Daily POS Reconciliation & Discrepancy Resolution](../../../prds/P006-daily-pos-reconciliation.md) *(downstream facade contract)*
- **ADRs:**
  - [A002 — HTTP Framework, Validation & Response Envelope (Express 5 + Zod 4)](../../../adrs/A002-http-and-validation.md)
  - [A003 — Database & ODM (MongoDB 8 Replica Set + Mongoose 8)](../../../adrs/A003-database-and-odm.md)
  - [A004 — MongoDB Multi-Tenant Indexing, Aggregations & Query-Plan Verification](../../../adrs/A004-mongodb-data-modeling-and-performance.md)
  - [A005 — Modular Monolith Architecture](../../../adrs/A005-architecture-style.md)
  - [A006 — Money Precision, Append-Only Double-Entry Ledger & Wallet Hold](../../../adrs/A006-money-ledger-and-wallet-hold.md)
  - [A007 — Idempotency, Voucher Rate Limiting & Upsert-Only Menu Sync](../../../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)
  - [A008 — MongoDB Transactional Outbox & Background Worker](../../../adrs/A008-async-outbox-and-background-worker.md)
  - [A009 — Observability & Safe Data Correction](../../../adrs/A009-observability-and-safe-data-correction.md)
  - [A010 — Authentication Boundary (`x-pos-token` vs Partner Auth)](../../../adrs/A010-authentication-boundary.md)
  - [A011 — Test Framework & MongoDB Integration Test Strategy](../../../adrs/A011-test-framework-and-integration-strategy.md)
- **Engineering Specs:**
  - [architecture.md](../../architecture.md) (§2.3, §3.1–§3.4, §4, §5)
  - [database.md](../../database.md) (§2, §3, §4.1–§4.2, §5.1–§5.2)

---

## How

### 1. Modular Monolith Boundaries & Public Facade (`architecture.md` §3.3)
- `src/modules/orders/` may import **only** from:
  - `src/platform/*` (auth, database, errors, http, logging, money, outbox, phone, tenant)
  - `src/modules/wallet-ledger/index.ts` (`walletLedgerFacade.creditCashback`)
- `orders` MUST NOT import any internal files from `wallet-ledger` (e.g., `wallet.model.ts`, `wallet.repository.ts`, `ledger.service.ts`) and MUST NOT import from `pos-sync`.
- `src/modules/orders/index.ts` exports:
  - `createOrdersRouter(options?)`
  - `ordersFacade`:
    - `readOrdersByDateRange({ merchantId, startUtc, endUtc, branchId? }, session?)` — index-backed read for `reconciliation` (`T007`) and `wiser-analytics` (`T006`).
    - `updateOrderStatus({ merchantId, externalOrderId, status }, session?)` — guarded status transition (`closed → voided | refunded`) for reconciliation-approved adjustments (`T007`).
  - `ORDER_CREATED_OUTBOX_TYPE = "order.created"`
  - Public TypeScript types.

### 2. Layer Breakdown
| File | Responsibility |
| :--- | :--- |
| `src/modules/orders/order.model.ts` | Mongoose 8 `OrderModel` (`orders` collection) with strict TypeScript interfaces (`OrderDocument`, `OrderItemSnapshot`, `OrderStatus = "closed" \| "voided" \| "refunded"`), embedded `items[]`, integer `*Minor` monetary fields, nullable `customerPhone`, canonical UTC `completedAt` & `createdAt`, and the 3 ESR indexes from `database.md` §4.1 (`autoIndex: process.env.NODE_ENV !== "production"`). |
| `src/modules/orders/order.repository.ts` | Encapsulates `createOrder`, `findByExternalOrderId`, `findByDateRange`, and `updateStatusByExternalOrderId`. Every method requires `merchantId` and accepts optional `session?: ClientSession`. |
| `src/modules/orders/order.schema.ts` | Zod 4 top-level `orderCreateBodySchema` (validating `externalOrderId`, `externalBranchId`, optional `customerPhone` via `e164PhoneSchema`, non-empty bounded `items[]` max 200 items, decimal monetary fields, optional `completedAt` ISO-8601 UTC date) plus currency-aware amount conversion helper using `toMinorUnits` against `req.merchant.currency`. |
| `src/modules/orders/order.service.ts` | Pure framework-agnostic service: resolves active branch, converts/validates monetary totals (`grossTotalMinor`, `discountMinor`, `walletRedeemedMinor`), computes `expectedNetPaidMinor = grossTotalMinor - discountMinor - walletRedeemedMinor` (rejecting `discountMinor + walletRedeemedMinor > grossTotalMinor` or mismatched optional `netPaid` with `400`), computes `lineTotalMinor = unitPriceMinor * quantity` per receipt item without requiring `sum(lineTotalMinor) === grossTotalMinor` (allowing GCC VAT/service charges in `grossTotal`), computes `cashbackEarnedMinor = calculateCashbackMinor(netPaidMinor, merchant.cashbackRateBps)` (only when `customerPhone` is present), runs `withTransactionRetry` to atomically insert the order, credit cashback via `walletLedgerFacade.creditCashback(..., session)` when `customerPhone` is present and `cashbackEarnedMinor > 0`, and enqueue `order.created` via `outboxRepository.enqueue(..., session)`. Maps duplicate-key `E11000` to `AppError.conflict` (`409`). |
| `src/modules/orders/order.controller.ts` | Express 5 controller extracting `req.merchant`, updating correlation context (`branchId`), invoking `orderService.createOrder`, formatting decimal currency response values via `fromMinorUnits`, and returning `200` in Nugttah's bilingual envelope. |
| `src/modules/orders/order.routes.ts` | Express 5 router mounting `POST /order-create` with `posAuthMiddleware` → `createMerchantRateLimiter` → `validate({ body: orderCreateBodySchema })` → `controller.createOrder`. |
| `src/modules/orders/index.ts` | Public facade exporting `createOrdersRouter`, `ordersFacade`, `ORDER_CREATED_OUTBOX_TYPE`, and public DTO types. |

### 3. Database Collection, ESR Indexes & Transaction Boundary (`database.md` §2, §4.1, §5.2)
- **Collection:** `orders`
  - `_id: ObjectId`
  - `merchantId: ObjectId` (required)
  - `branchId: ObjectId` (required)
  - `externalOrderId: string` (required, trimmed, max 128 chars)
  - `customerPhone: string | null` (normalized E.164 or `null` for anonymous orders)
  - `items: Array<{ externalItemId: string; name: { en: string; ar: string }; unitPriceMinor: number; quantity: number; lineTotalMinor: number }>` (non-empty, bounded max 200 items)
  - `grossTotalMinor: number` (non-negative safe integer)
  - `discountMinor: number` (non-negative safe integer, default `0`)
  - `walletRedeemedMinor: number` (non-negative safe integer, default `0`)
  - `netPaidMinor: number` (non-negative safe integer; `grossTotalMinor - discountMinor - walletRedeemedMinor`)
  - `cashbackEarnedMinor: number` (non-negative safe integer; `0` for anonymous orders or when `netPaidMinor === 0`)
  - `currency: "SAR" | "KWD" | "AED"`
  - `status: "closed" | "voided" | "refunded"` (created as `"closed"`)
  - `completedAt: Date` (canonical UTC; defaults to `now` if omitted by POS)
  - `createdAt: Date` (canonical UTC)
  - **No TTL index** on `orders` (`database.md` §4.2 Rule 2).
- **ESR Indexes:**
  1. `{ merchantId: 1, externalOrderId: 1 }` (`unique: true`) — enforces idempotency (`E11000` → `409 Conflict`) without cross-merchant collision.
  2. `{ merchantId: 1, completedAt: -1, branchId: 1 }` — merchant-wide UTC date-range scans for Wiser & Reconciliation.
  3. `{ merchantId: 1, branchId: 1, completedAt: -1 }` — branch-filtered UTC date-range queries (strict ESR).
- **Transaction Boundary (`withTransactionRetry` — `snapshot` / `majority` / `primary`):**
  1. `orders.create([orderDoc], { session })`
  2. If `customerPhone !== null && cashbackEarnedMinor > 0`:
     `walletLedgerFacade.creditCashback({ merchantId, customerPhone, currency, amountMinor: cashbackEarnedMinor, referenceId: order._id.toString(), reason: "POS order cashback earn" }, session)`
  3. `outboxRepository.enqueue({ merchantId, type: "order.created", payload: { orderId, externalOrderId, branchId, customerPhone, grossTotalMinor, netPaidMinor, cashbackEarnedMinor, currency, completedAt } }, session)`
  - If any step throws (e.g., `E11000` on `orders`, or simulated failure in `walletLedgerFacade`), the entire MongoDB transaction aborts and **none** of `orders`, `wallets`, `ledger_entries`, or `outbox_jobs` are modified.

### 4. Test Plan (`Vitest 3` + `Supertest 7` + MongoDB 8 Replica Set `rs0`)
- **Unit Tests (`tests/unit/orders/`):**
  - `order.schema.test.ts`: Validates payload shape, E.164 phone normalization, optional anonymous `customerPhone`, decimal precision rejection (`SAR`/`AED` 3 decimals, `KWD` 4 decimals), negative amounts, `discount + walletRedeemed > grossTotal`, empty/oversized `items[]`, and UTC timestamp parsing.
  - `order.service.test.ts`: Tests net-paid cashback calculation (`SAR` 2 decimals, `KWD` 3 decimals, `AED` 2 decimals), partial wallet payment (`100 SAR - 30 SAR wallet = 70 SAR net paid → 7.00 SAR = 700 halalas` at 10% cashback), floor rounding on fractional minor units, anonymous orders skipping `walletLedgerFacade.creditCashback`, zero-cashback orders (`netPaidMinor === 0` or `cashbackRateBps === 0`) skipping `creditCashback`, `E11000` → `409 Conflict`, and unknown/inactive branch → `404 Not Found`.
- **Integration & Concurrency Tests (`tests/integration/orders/`):**
  - Full HTTP lifecycle via `Supertest 7` against live MongoDB 8 Replica Set (`rs0`):
    - Valid order with customer phone → `200`, creates `orders`, upserts/credits `wallets.currentBalanceMinor`, appends paired `ledger_entries` (`customer_wallet` + `merchant_liability` summing to `0`), and enqueues `order.created` in `outbox_jobs`.
    - Partial wallet payment order (e.g., 100 SAR gross, 30 SAR wallet, 70 SAR net paid at 10% → 7.00 SAR = 700 halalas cashback).
    - KWD 3-decimal merchant order (e.g., `10.500 KWD` at 5% → `0.525 KWD` = `525 fils`, zero float drift).
    - Duplicate `externalOrderId` for the same merchant → `409 Conflict`, wallet balance, ledger count, and outbox count remain unchanged.
    - **Concurrent duplicate `order-create` race (`Promise.all` with 5 identical requests):** exactly **1** returns `200`, **4** return `409 Conflict`, wallet is credited once, exactly 1 paired ledger transaction group exists, and exactly 1 `outbox_jobs` record exists.
    - **Concurrent distinct orders for the same customer (`Promise.all` with 5 distinct `externalOrderId`s):** verifies `withTransactionRetry` handles MongoDB `WriteConflict` cleanly and final `wallets.currentBalanceMinor` equals the exact sum of all 5 cashback credits and all `ledger_entries`.
    - Same `externalOrderId` submitted by **Merchant B** succeeds independently (`200`, no cross-merchant collision or wallet leakage).
    - Anonymous order (no `customerPhone`) → `200`, records `orders` and `outbox_jobs`, creates zero `wallets` and zero `ledger_entries`.
    - **Transaction atomicity / rollback test:** Simulated failure inside `walletLedgerFacade.creditCashback` aborts the transaction so zero `orders`, zero `wallets`, zero `ledger_entries`, and zero `outbox_jobs` are persisted.
    - Missing/invalid `x-pos-token` → `401 Unauthorized`; unknown/other-merchant `externalBranchId` → `404 Not Found`; rate limit exceeded → `429 Too Many Requests`.
    - **`explain("executionStats")` verification (`A004`):** Asserts `IXSCAN` (zero `COLLSCAN`) for:
      1. `{ merchantId, externalOrderId }` lookup
      2. `{ merchantId, completedAt: { $gte, $lt } }` merchant-wide date-range query (`ordersFacade.readOrdersByDateRange`)
      3. `{ merchantId, branchId, completedAt: { $gte, $lt } }` branch-filtered date-range query.

---

## API

### `POST /api/v1/pos/order-create`

- **Auth Middleware:** `posAuthMiddleware` (`x-pos-token` header; injects `req.merchant`; any `merchantId` in request body is rejected/ignored)
- **Rate Limit:** `createMerchantRateLimiter` (per-merchant in-memory sliding window)
- **Required Headers:**
  - `x-pos-token: <merchant-pos-token>`
  - `Content-Type: application/json`
- **Request Body (Zod 4 Schema):**
  ```json
  {
    "externalOrderId": "POS-ORD-2026-0001",
    "externalBranchId": "BR-RIYADH-01",
    "customerPhone": "+966501234567",
    "items": [
      {
        "externalItemId": "ITEM-LATTE-01",
        "name": { "en": "Iced Latte", "ar": "لاتيه مثلج" },
        "unitPrice": 25.0,
        "quantity": 4
      }
    ],
    "grossTotal": 100.0,
    "discount": 0,
    "walletRedeemed": 30.0,
    "netPaid": 70.0,
    "completedAt": "2026-12-14T18:30:00.000Z"
  }
  ```
  - `customerPhone`: optional / nullable (normalized to canonical E.164 when provided; omitted or `null` for anonymous orders).
  - `discount`: optional, defaults to `0`.
  - `walletRedeemed`: optional, defaults to `0`.
  - `netPaid`: optional. The server always computes `expectedNetPaidMinor = grossTotalMinor - discountMinor - walletRedeemedMinor`, rejects with `400` if `discountMinor + walletRedeemedMinor > grossTotalMinor`, and when `netPaid` is provided, rejects with `400` if it does not exactly equal `expectedNetPaidMinor`.
  - `items`: non-empty array (max 200 items). Each item carries `{ externalItemId, name: { en, ar }, unitPrice, quantity }`; the server computes `lineTotalMinor = unitPriceMinor * quantity` and does **not** require `sum(lineTotalMinor) === grossTotalMinor` (accommodating GCC 15% VAT / service charges included in `grossTotal`).
  - `completedAt`: optional ISO-8601 UTC timestamp string; defaults to server UTC `now`.
  - Decimal monetary fields (`unitPrice`, `grossTotal`, `discount`, `walletRedeemed`, `netPaid`) are validated against `req.merchant.currency` precision (`SAR: 2`, `KWD: 3`, `AED: 2`) and converted immediately to exact integer minor units.
- **Success Response (`200 OK`):**
  ```json
  {
    "statusCode": 200,
    "message": {
      "en": "Order recorded successfully",
      "ar": "تم تسجيل الطلب بنجاح"
    },
    "data": {
      "orderId": "675f...",
      "externalOrderId": "POS-ORD-2026-0001",
      "externalBranchId": "BR-RIYADH-01",
      "customerPhone": "+966501234567",
      "currency": "SAR",
      "grossTotal": 100,
      "discount": 0,
      "walletRedeemed": 30,
      "netPaid": 70,
      "cashbackEarned": 7,
      "walletBalance": {
        "currentBalance": 7,
        "heldBalance": 0,
        "availableBalance": 7
      },
      "status": "closed",
      "completedAt": "2026-12-14T18:30:00.000Z"
    }
  }
  ```
  *(When `customerPhone` is `null`, `cashbackEarned` is `0` and `walletBalance` is `null`.)*
- **Error Status Codes (all in bilingual `{ statusCode, message: { en, ar }, data: null }` envelope):**
  - `400 Bad Request` — Zod validation error, invalid phone format, excessive currency decimal precision, `discount + walletRedeemed > grossTotal`, or `netPaid` mismatch.
  - `401 Unauthorized` — Missing, invalid, expired-grace, or inactive `x-pos-token`.
  - `404 Not Found` — `externalBranchId` not found or inactive for the authenticated merchant.
  - `409 Conflict` — Duplicate `externalOrderId` for the authenticated merchant (`E11000`).
  - `429 Too Many Requests` — Merchant rate limit exceeded (with `Retry-After` header).

---

## Acceptance Criteria

- **AC1:** Submitting a valid `POST /api/v1/pos/order-create` with a `customerPhone` atomically inserts the order in `orders`, credits the customer's merchant-scoped wallet in `wallets` with exact cashback calculated on `netPaidMinor` (floor-rounded to whole minor units), appends balanced double-entry `ledger_entries` (`customer_wallet` + `merchant_liability` summing to `0`), and enqueues an `order.created` job in `outbox_jobs`.
- **AC2:** On a partial wallet payment order (e.g., `100.00 SAR` gross, `30.00 SAR` wallet redeemed, `70.00 SAR` net paid at `10%` cashback), cashback is calculated strictly on `70.00 SAR` (`7.00 SAR` = `700` halalas), never on `100.00 SAR`.
- **AC3:** Submitting the same `externalOrderId` a second time (sequentially or concurrently) for the same merchant returns `409 Conflict` in the bilingual envelope, leaving `orders`, `wallets`, `ledger_entries`, and `outbox_jobs` unchanged.
- **AC4:** Submitting the same `externalOrderId` for a different authenticated merchant succeeds independently (`200 OK`) with complete tenant and wallet isolation.
- **AC5:** Submitting a valid order without `customerPhone` persists the order and enqueues `order.created` with `cashbackEarned: 0` and `walletBalance: null`, creating zero `wallets` and zero `ledger_entries` documents.
- **AC6:** Multi-currency precision works accurately with zero floating-point drift across `SAR` (2 decimals), `KWD` (3 decimals), and `AED` (2 decimals), rejecting excessive decimal precision with `400 Bad Request`.
- **AC7:** If cashback crediting fails inside the transaction, the entire MongoDB transaction rolls back so no orphan order, wallet mutation, ledger entry, or outbox job is committed.
- **AC8:** Concurrent distinct orders for the same customer under MongoDB `WriteConflict` retry cleanly via `withTransactionRetry`, leaving `wallets.currentBalanceMinor` equal to the exact sum of the customer's `ledger_entries` and paired customer/merchant ledger totals equal to `0`.
- **AC9:** `ordersFacade.readOrdersByDateRange` and `ordersFacade.updateOrderStatus` are exposed via `src/modules/orders/index.ts`, with zero deep cross-module imports (verified by ESLint rules), and `.explain("executionStats")` confirms `IXSCAN` (zero `COLLSCAN`) on all critical `orders` queries.
- **AC10:** `src/worker.ts` registers a lightweight structured-logging handler for `"order.created"` so `OutboxRunner` marks enqueued `order.created` jobs as `completed` rather than dead-lettering them.

---

## Open Questions

None.
