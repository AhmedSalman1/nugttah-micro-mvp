# T005 Implementation Summary — POS Order Sync & Loyalty Cashback Earn (`orders`)

- **Task:** `T005` ([task.md](./task.md))
- **Branch:** `feat/T005-orders-cashback-earn`

## Files Created & Modified

### Domain Module (`src/modules/orders/`)
- `src/modules/orders/order.model.ts` — Mongoose 8 `OrderModel` (`orders` collection), `OrderDocument` and `OrderItemSnapshot` interfaces, integer minor-unit validators, `autoIndex: process.env["NODE_ENV"] !== "production"`, and the 3 ESR indexes from `database.md` §4.1 (`{ merchantId: 1, externalOrderId: 1 }` unique, `{ merchantId: 1, completedAt: -1, branchId: 1 }`, `{ merchantId: 1, branchId: 1, completedAt: -1 }`; no TTL index).
- `src/modules/orders/order.repository.ts` — Tenant-scoped repository (`createOrder`, `findByExternalOrderId`, `findByDateRange`, `updateStatusByExternalOrderId`) requiring `merchantId` and accepting optional `session?: ClientSession` on every method.
- `src/modules/orders/order.schema.ts` — Zod 4 `orderCreateBodySchema` (E.164 optional/nullable `customerPhone`, bounded `items[]` max 200, ISO-8601 UTC `completedAt`) and `parseOrderMonetaryAmounts` converting POS decimal amounts to exact integer minor units against `req.merchant.currency` and validating `discount + walletRedeemed <= grossTotal` and optional `netPaid` parity.
- `src/modules/orders/order.service.ts` — Framework-agnostic domain service (zero `express` imports) resolving active branch via `tenantRepository`, calculating cashback strictly on `netPaidMinor` via `calculateCashbackMinor`, executing `withTransactionRetry` (`snapshot`/`majority`) to atomically insert `orders`, credit cashback via `walletLedgerFacade.creditCashback(..., session)` when `customerPhone` is present and `cashbackEarnedMinor > 0`, and enqueue `order.created` via `outboxRepository.enqueue(..., session)`. Maps MongoDB `E11000` to `409 Conflict` and exposes `readOrdersByDateRange` and `updateOrderStatus` (`closed → voided | refunded`).
- `src/modules/orders/order.controller.ts` — Express 5 controller extracting `req.merchant`, updating `AsyncLocalStorage` correlation context (`branchId`), formatting decimal currency amounts via `fromMinorUnits`, and returning the bilingual `{ statusCode, message: { en, ar }, data }` envelope.
- `src/modules/orders/order.routes.ts` — Express 5 router mounting `POST /order-create` with `posAuthMiddleware` → `createMerchantRateLimiter` → `validate({ body: orderCreateBodySchema })` → `controller.createOrder`.
- `src/modules/orders/index.ts` — Public module facade exporting `createOrdersRouter`, `ordersFacade` (`readOrdersByDateRange`, `updateOrderStatus`), `ORDER_CREATED_OUTBOX_TYPE`, and public DTO/result types.

### App & Worker Wiring
- `src/app.ts` — Mounted `createOrdersRouter(options.ordersRouterOptions)` under `/api/v1/pos`.
- `src/worker.ts` — Registered a structured-logging handler for `ORDER_CREATED_OUTBOX_TYPE` (`"order.created"`) on `OutboxRunner` so queued `order.created` jobs complete cleanly instead of dead-lettering.

### Tests
- `tests/unit/orders/order.schema.test.ts` — 12 unit tests covering schema validation, E.164 normalization, anonymous orders, item bounds, UTC timestamps, GCC currency precision (`SAR`/`KWD`/`AED`), negative/excess-decimal rejection, and `netPaid` consistency.
- `tests/unit/orders/order.service.test.ts` — 6 unit tests covering net-paid cashback calculation, partial wallet payment (`100 SAR - 30 SAR = 70 SAR → 700 halalas`), KWD/AED floor rounding, anonymous & zero-cashback skip behavior, `404` branch lookup, and `E11000 → 409 Conflict`.
- `tests/integration/orders.integration.test.ts` — 10 integration tests against live MongoDB 8 Replica Set (`rs0`) covering AC1–AC10, including 5-way concurrent duplicate race (`1x 200`, `4x 409`), 5-way concurrent distinct orders for the same customer (`WriteConflict` retry parity), mid-transaction rollback atomicity, cross-merchant tenant isolation, `401`/`404`/`429` enforcement, `ordersFacade` read/status transitions, `OutboxRunner` completion, and `.explain("executionStats")` `IXSCAN` verification across all 3 ESR indexes.

## Automated Checks

| Check | Command | Result |
| :--- | :--- | :--- |
| Linter (incl. Modular Monolith boundary rules) | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Typecheck | `npm run typecheck` | Passed (0 errors) |
| Full Unit + Integration Suite | `npm test` | **23/23 files passed, 115/115 tests passed, 0 failed, 0 skipped** |

## Live HTTP Verification

Verified against a live Express 5 instance (`npx tsx src/server.ts` on port `3099`) backed by MongoDB 8 Replica Set (`rs0`), then cleanly shut down and cleaned up:

| Request | Observed Status | Verification |
| :--- | :--- | :--- |
| `POST /api/v1/pos/order-create` (no `x-pos-token`) | `401` | Bilingual unauthorized envelope |
| `POST /api/v1/pos/order-create` (`netPaid` mismatch) | `400` | Bilingual bad-request envelope |
| `POST /api/v1/pos/order-create` (unknown `externalBranchId`) | `404` | Bilingual not-found envelope |
| `POST /api/v1/pos/order-create` (`100 SAR` gross, `30 SAR` wallet, `70 SAR` net @ `10%`) | `200` | `cashbackEarned: 7`, `walletBalance.availableBalance: 7`, `{ en, ar }` envelope |
| `POST /api/v1/pos/order-create` (duplicate `externalOrderId`) | `409` | Bilingual conflict envelope; wallet, ledger, and outbox unchanged |
| `POST /api/v1/pos/order-create` (anonymous, no `customerPhone`) | `200` | `customerPhone: null`, `cashbackEarned: 0`, `walletBalance: null` |
| `POST /api/v1/pos/wallet/check` (`+966501234567`) | `200` | Confirmed persisted `currentBalance: 7`, `heldBalance: 0`, `availableBalance: 7`; DB counts verified (`orders: 2`, `wallets: 1`, `ledgerEntries: 2`, `outboxJobs: 2`) |

## Deviations

None. All acceptance criteria (`AC1`–`AC10`), architecture boundaries, and database/indexing rules were implemented strictly to `task.md`, `architecture.md`, and `database.md`.
