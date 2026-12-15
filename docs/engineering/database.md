# Nugttah Micro-MVP — Database Design & Indexing Strategy

- **Status:** Approved (Aligned with Approved PRDs `P001`–`P006` and ADRs `A003`, `A004`, `A006`, `A007`, `A008`, `A009`, `A010`, `A014`)
- **Database Engine:** MongoDB 8 (Single-Node Replica Set `rs0` in Docker Compose via one-shot `mongo-init` sidecar)
- **ODM:** Mongoose 8 (`strictQuery: true`, explicit TypeScript interfaces, `autoIndex: false` in production, explicit `ClientSession` propagation)

---

## 1. Why MongoDB 8 Replica Set + Mongoose 8 for Nugttah

Per [A003](../adrs/A003-database-and-odm.md) and [A014](../adrs/A014-docker-replica-set-initialization.md), MongoDB 8 (Replica Set `rs0`) with Mongoose 8 is chosen for four concrete engineering reasons:

1. **Multi-Document ACID Transactions for Financial Consistency:** Running MongoDB 8 as a Replica Set (`rs0`) unlocks full multi-document ACID transactions with `snapshot` read concern and `majority` write concern. This allows `order-create`, `wallet-hold` transitions, and reconciliation adjustments to atomically update `orders`, `wallets`, append-only double-entry `ledger_entries`, and `outbox_jobs` in a single commit—eliminating dual-write drift without introducing distributed sagas or external queues ([A006](../adrs/A006-money-ledger-and-wallet-hold.md), [A008](../adrs/A008-async-outbox-and-background-worker.md)).
2. **Flexible Nested Catalog & POS Modifiers:** POS menus vary widely across restaurants and cafes (bilingual `{ en, ar }` names, category metadata, branch-scoped pricing, and optional nested modifier/option groups). MongoDB's document model stores bounded menu metadata and historical order line-item snapshots natively without complex EAV tables or multi-table joins ([P002](../prds/P002-menu-sync.md), [A003](../adrs/A003-database-and-odm.md)).
3. **Expressive Aggregation Pipelines for Wiser Analytics:** Wiser's Business Health Summary, Menu Engineering, and Loyalty ROI views ([P005](../prds/P005-wiser-merchant-analytics.md)) map cleanly to index-backed MongoDB Aggregation Pipelines (`$match` leading with `merchantId` → `$unwind` / `$group` / `$facet`), combining pre-aggregated `daily_analytics` with bounded live current-day aggregations ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md)).
4. **Production Stack Parity:** Nugttah's production backend runs on Node.js + MongoDB + Mongoose. Using Mongoose 8 with strict schemas, explicit TypeScript document interfaces, and `.explain("executionStats")` verification ensures 100% alignment between local development, integration tests ([A011](../adrs/A011-test-framework-and-integration-strategy.md)), and production behavior.

---

## 2. Entity-Relationship Diagram (Mermaid ERD)

All monetary amounts are stored as **exact integer minor units** (`*Minor` fields: `SAR × 100`, `KWD × 1000`, `AED × 100` per [P001](../prds/P001-merchant-isolation-and-currency.md) and [A006](../adrs/A006-money-ledger-and-wallet-hold.md)). All timestamps are canonical **UTC** (`Date`).

```mermaid
erDiagram
    MERCHANTS ||--o{ BRANCHES : "has"
    MERCHANTS ||--o{ MENU_ITEMS : "owns"
    BRANCHES ||--o{ MENU_ITEMS : "scopes"
    MERCHANTS ||--o{ MENU_SYNC_AUDITS : "logs"
    BRANCHES ||--o{ MENU_SYNC_AUDITS : "scopes"
    MERCHANTS ||--o{ ORDERS : "records"
    BRANCHES ||--o{ ORDERS : "fulfills"
    MERCHANTS ||--o{ WALLETS : "isolates"
    WALLETS ||--o{ LEDGER_ENTRIES : "audited_by"
    WALLETS ||--o{ WALLET_HOLDS : "reserves"
    MERCHANTS ||--o{ VOUCHERS : "issues"
    MERCHANTS ||--o{ DAILY_ANALYTICS : "rolls_up"
    BRANCHES ||--o{ DAILY_ANALYTICS : "scopes"
    MERCHANTS ||--o{ RECONCILIATION_REPORTS : "audits"
    RECONCILIATION_REPORTS ||--o{ RECONCILIATION_DISCREPANCIES : "flags"
    MERCHANTS ||--o{ OUTBOX_JOBS : "enqueues"

    MERCHANTS {
        ObjectId _id PK
        object name "en, ar"
        string currency "SAR | KWD | AED"
        int cashbackRateBps "basis points"
        string posTokenHash "SHA-256 active"
        string previousPosTokenHash "nullable grace-window"
        date previousPosTokenExpiresAt "nullable UTC"
        string partnerApiKeyHash "SHA-256 partner auth"
        boolean isActive
        date createdAt
        date updatedAt
    }

    BRANCHES {
        ObjectId _id PK
        ObjectId merchantId FK
        string externalBranchId
        object name "en, ar"
        boolean isActive
        date createdAt
        date updatedAt
    }

    MENU_ITEMS {
        ObjectId _id PK
        ObjectId merchantId FK
        ObjectId branchId FK
        string externalItemId
        object category "embedded: externalCategoryId, name"
        object name "en, ar"
        int priceMinor "non-negative integer"
        string currency
        array modifierGroups "embedded bounded POS modifiers"
        boolean isAvailable
        boolean isDeleted "explicit only; never auto-set"
        date deletedAt "nullable UTC"
        date createdAt
        date updatedAt
    }

    MENU_SYNC_AUDITS {
        ObjectId _id PK
        ObjectId merchantId FK
        ObjectId branchId FK
        string requestId
        int createdCount
        int updatedCount
        int softDeletedCount
        int rejectedCount
        array rejectedItems "bounded validation summary"
        date completedAt "UTC"
    }

    ORDERS {
        ObjectId _id PK
        ObjectId merchantId FK
        ObjectId branchId FK
        string externalOrderId "unique per merchant"
        string customerPhone "nullable for anonymous orders"
        array items "embedded receipt line-item snapshot"
        int grossTotalMinor
        int discountMinor
        int walletRedeemedMinor
        int netPaidMinor "earning base"
        int cashbackEarnedMinor
        string currency
        string status "closed | voided | refunded"
        date completedAt "UTC"
        date createdAt
    }

    WALLETS {
        ObjectId _id PK
        ObjectId merchantId FK
        string customerPhone "normalized E.164"
        string currency
        int currentBalanceMinor "cached; equals ledger sum"
        int heldBalanceMinor "active holds total"
        date createdAt
        date updatedAt
    }

    LEDGER_ENTRIES {
        ObjectId _id PK
        ObjectId merchantId FK
        string transactionGroupId "pairs customer + merchant legs"
        string accountType "customer_wallet | merchant_liability"
        string customerPhone "nullable on merchant leg"
        string type "cashback_earn | wallet_redeem | reconciliation_adjustment"
        string reason
        string referenceId "orderId | walletHoldId | reportId"
        int amountMinor "signed; paired sum == 0"
        int balanceAfterMinor
        string currency
        date createdAt "append-only UTC"
    }

    VOUCHERS {
        ObjectId _id PK
        ObjectId merchantId FK
        string code "unique per merchant"
        string status "active | redeemed | expired"
        int valueMinor
        string currency
        date expiresAt "UTC"
        date redeemedAt "nullable UTC"
        string redeemedOrderRef "nullable"
        date createdAt
    }

    WALLET_HOLDS {
        ObjectId _id PK
        ObjectId merchantId FK
        string customerPhone
        string idempotencyKey "unique per merchant"
        int orderTotalMinor
        int amountMinor
        int remainingDueMinor
        string currency
        string status "held | completed | released"
        date expiresAt "now + 15 minutes UTC"
        date completedAt "nullable UTC"
        date releasedAt "nullable UTC"
        string releaseReason "nullable: cancelled | expired"
        date createdAt
        date updatedAt
    }

    DAILY_ANALYTICS {
        ObjectId _id PK
        ObjectId merchantId FK
        ObjectId branchId FK "nullable for merchant-level daily rollup"
        string dateUtc "YYYY-MM-DD"
        int orderCount
        int grossSalesMinor
        int netPaidMinor
        int uniqueCustomersCount
        int repeatCustomersCount
        int cashbackIssuedMinor
        int cashbackRedeemedMinor
        array itemStats "embedded bounded daily item rollup"
        date computedAt "UTC"
    }

    RECONCILIATION_REPORTS {
        ObjectId _id PK
        ObjectId merchantId FK
        string dateUtc "YYYY-MM-DD"
        string status "matched | pending_review | resolved"
        object posSummary "embedded 24h POS totals"
        object nugttahSummary "embedded 24h Nugttah totals"
        int discrepancyCount
        date createdAt
        date updatedAt
    }

    RECONCILIATION_DISCREPANCIES {
        ObjectId _id PK
        ObjectId merchantId FK
        ObjectId reportId FK
        string dateUtc "YYYY-MM-DD"
        string externalOrderId
        string status "pending_review | resolved"
        string expectedPosState
        string nugttahRecordedState
        int monetaryVarianceMinor
        int cashbackVarianceMinor
        string approvedBy "nullable operator id"
        string adjustmentTransactionGroupId "nullable"
        date resolvedAt "nullable UTC"
        date createdAt
    }

    OUTBOX_JOBS {
        ObjectId _id PK
        ObjectId merchantId FK "nullable for global jobs"
        string type "event or job type"
        object payload
        string status "pending | processing | completed | dead_letter"
        int attempts
        int maxAttempts
        date nextRunAt "UTC"
        date lockedAt "nullable UTC"
        string workerId "nullable"
        string lastError "nullable"
        object correlationContext "requestId, merchantId, branchId, idempotencyKey"
        date completedAt "nullable UTC"
        date createdAt
        date updatedAt
    }
```

> **Note on Rate Limiting ([A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)):** Per-voucher (`reward-check` 5/5s, `reward-redeem` 1/5s) and merchant rate limits use an **in-memory sliding window** in the MVP, so no rate-limiting collection is persisted in MongoDB.

---

## 3. Relationship & Modeling Decisions (Embedding vs. Referencing)

Every relationship is modeled to respect MongoDB's 16 MB document ceiling, avoid unbounded array growth, and align with actual access patterns.

| Relationship | Strategy | Rationale |
| :--- | :--- | :--- |
| `orders` → `items[]` | **Embed** | A POS receipt has a naturally bounded number of line items (typically 1–30). Embedding snapshots the exact `externalItemId`, item name, unit price, and quantity at purchase time so later `menu-push` price updates or `isDeleted: true` soft-deletes never corrupt historical receipts or Wiser Menu Engineering ([P002](../prds/P002-menu-sync.md) AC3). |
| `menu_items` → `category`, `modifierGroups[]` | **Embed** | Category metadata and optional POS modifier/option groups are small, bounded per item, and always read/upserted together during `menu-push` `bulkWrite`. |
| `reconciliation_reports` → `posSummary`, `nugttahSummary` | **Embed** | Fixed-size 1:1 summary objects comparing aggregate 24h totals (`orderCount`, `grossSalesMinor`, `voidedTotalMinor`, `refundedTotalMinor`) for the Fast Summary Check ([P006](../prds/P006-daily-pos-reconciliation.md)). |
| `daily_analytics` → `itemStats[]` | **Embed** | Bounded by the number of distinct menu items sold at a single branch on a single UTC day. Keeps historical Menu Engineering reads to a single indexed document per `(merchantId, dateUtc, branchId)`. |
| `merchants` → `branches` | **Reference** | Enterprise restaurant chains can grow to hundreds of branches. Referencing via `merchantId` avoids unbounded arrays on `merchants` and keeps branch-level indexing clean. |
| `wallets` → `ledger_entries` | **Reference** | `ledger_entries` is an append-only financial history that grows indefinitely for active customers. Embedding it inside `wallets` would cause unbounded array growth, document relocation overhead, and eventual 16 MB document failure. |
| `wallets` → `wallet_holds` | **Reference** | Holds have an independent state machine (`held → completed | released`) and must be swept globally across all merchants by `{ status: 1, expiresAt: 1 }` without scanning `wallets`. |
| `reconciliation_reports` → `reconciliation_discrepancies` | **Reference** | During a major branch internet outage, a single day could produce hundreds or thousands of mismatched orders. Separating discrepancies prevents unbounded arrays on `reconciliation_reports` and enables a unique compound index `{ merchantId: 1, dateUtc: 1, externalOrderId: 1 }` to guarantee idempotent re-runs ([P006](../prds/P006-daily-pos-reconciliation.md) AC4). |
| `merchants` → `orders`, `menu_items`, `vouchers`, `outbox_jobs` | **Reference** | High-volume, unbounded operational collections partitioned logically by a mandatory leading `merchantId` field on every document and index. |

### Core Financial & Data Invariants
- **Closed-Loop Isolation:** `wallets` is uniquely keyed by `(merchantId, customerPhone)` ([P001](../prds/P001-merchant-isolation-and-currency.md)).
- **Computed Available Balance:** `availableBalanceMinor = currentBalanceMinor - heldBalanceMinor` is always derived—never stored as a third mutable field that could drift.
- **Append-Only Double-Entry Accounting:** `ledger_entries` is strictly insert-only (updates/deletes forbidden per [A006](../adrs/A006-money-ledger-and-wallet-hold.md) and [A009](../adrs/A009-observability-and-safe-data-correction.md)). Every movement inserts a paired `customer_wallet` leg and `merchant_liability` leg sharing `transactionGroupId` whose `amountMinor` values sum to `0`.
- **Anonymous Orders:** `orders.customerPhone` is nullable; when absent, the order is persisted for Wiser analytics without creating a `wallets` or `ledger_entries` document ([P003](../prds/P003-order-sync-and-loyalty-earn.md) Rule 8).

---

## 4. Complete Indexing Strategy (ESR Rule)

All compound indexes strictly follow MongoDB's **ESR Rule (Equality → Sort → Range)** and lead with `merchantId` on every tenant-scoped collection ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md)).

### 4.1 Index Catalog

| Collection | Index Keys | Options | ESR Breakdown | Purpose / Governing Requirement |
| :--- | :--- | :--- | :--- | :--- |
| `merchants` | `{ posTokenHash: 1 }` | `unique: true` | **E:** `posTokenHash` | Constant-time `x-pos-token` lookup ([A010](../adrs/A010-authentication-boundary.md)) |
| `merchants` | `{ previousPosTokenHash: 1 }` | `sparse: true` | **E:** `previousPosTokenHash` | Zero-downtime POS token rotation grace window ([A010](../adrs/A010-authentication-boundary.md)) |
| `merchants` | `{ partnerApiKeyHash: 1 }` | `unique: true, sparse: true` | **E:** `partnerApiKeyHash` | Partner & Operator auth lookup ([A010](../adrs/A010-authentication-boundary.md)) |
| `branches` | `{ merchantId: 1, externalBranchId: 1 }` | `unique: true` | **E:** `merchantId`, `externalBranchId` | Tenant-scoped POS branch resolution ([P001](../prds/P001-merchant-isolation-and-currency.md), [P002](../prds/P002-menu-sync.md)) |
| `menu_items` | `{ merchantId: 1, branchId: 1, externalItemId: 1 }` | `unique: true` | **E:** `merchantId`, `branchId`, `externalItemId` | Upsert-only `bulkWrite` key; prevents duplicate items ([P002](../prds/P002-menu-sync.md) AC4, [A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)) |
| `menu_items` | `{ merchantId: 1, branchId: 1, isDeleted: 1 }` | — | **E:** `merchantId`, `branchId`, `isDeleted` | Active branch catalog reads ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md)) |
| `menu_sync_audits` | `{ merchantId: 1, branchId: 1, completedAt: -1 }` | — | **E:** `merchantId`, `branchId` · **S:** `completedAt` | Audit history lookup per branch ([P002](../prds/P002-menu-sync.md) Rule 7) |
| `orders` | `{ merchantId: 1, externalOrderId: 1 }` | `unique: true` | **E:** `merchantId`, `externalOrderId` | Enforces `order-create` idempotency (`E11000` → `409 Conflict`) without cross-merchant collision ([P003](../prds/P003-order-sync-and-loyalty-earn.md) AC3–AC4, [A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)) |
| `orders` | `{ merchantId: 1, completedAt: -1, branchId: 1 }` | — | **E:** `merchantId` · **S/R:** `completedAt` (desc/range) · **E/Filter:** `branchId` | Wiser live current-day aggregation, daily rollups & reconciliation 24h window ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [P005](../prds/P005-wiser-merchant-analytics.md), [P006](../prds/P006-daily-pos-reconciliation.md)) |
| `orders` | `{ merchantId: 1, branchId: 1, completedAt: -1 }` | — | **E:** `merchantId`, `branchId` · **S/R:** `completedAt` | Branch-filtered Wiser live current-day queries (strict ESR when `branchId` equality is supplied) |
| `wallets` | `{ merchantId: 1, customerPhone: 1 }` | `unique: true` | **E:** `merchantId`, `customerPhone` | Enforces one closed-loop wallet per customer per merchant ([P001](../prds/P001-merchant-isolation-and-currency.md), [A004](../adrs/A004-mongodb-data-modeling-and-performance.md)) |
| `ledger_entries` | `{ merchantId: 1, customerPhone: 1, createdAt: -1 }` | — | **E:** `merchantId`, `customerPhone` · **S:** `createdAt` | Customer statement & balance verification queries ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md)) |
| `ledger_entries` | `{ merchantId: 1, referenceId: 1, type: 1 }` | — | **E:** `merchantId`, `referenceId`, `type` | Fast audit lookup by order, hold, or reconciliation report ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md)) |
| `ledger_entries` | `{ merchantId: 1, accountType: 1, createdAt: -1 }` | — | **E:** `merchantId`, `accountType` · **S/R:** `createdAt` | Wiser Loyalty ROI aggregation over UTC date ranges ([P005](../prds/P005-wiser-merchant-analytics.md)) |
| `vouchers` | `{ merchantId: 1, code: 1 }` | `unique: true` | **E:** `merchantId`, `code` | Atomic `findOneAndUpdate` voucher check & single-use redemption ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)) |
| `wallet_holds` | `{ merchantId: 1, idempotencyKey: 1 }` | `unique: true` | **E:** `merchantId`, `idempotencyKey` | Idempotent wallet hold placement; retries return original outcome ([P004](../prds/P004-reward-redemption-and-wallet-hold.md) AC7, [A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)) |
| `wallet_holds` | `{ status: 1, expiresAt: 1 }` | — | **E:** `status` · **R/S:** `expiresAt` | Background Hold Sweeper claiming expired `held` records (`expiresAt <= now`) ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [A006](../adrs/A006-money-ledger-and-wallet-hold.md)) |
| `daily_analytics` | `{ merchantId: 1, dateUtc: 1, branchId: 1 }` | `unique: true` | **E:** `merchantId` · **R/S:** `dateUtc` · **E/Filter:** `branchId` | Idempotent daily rollup upsert & historical Wiser date-range queries ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [P005](../prds/P005-wiser-merchant-analytics.md)) |
| `reconciliation_reports` | `{ merchantId: 1, dateUtc: 1 }` | `unique: true` | **E:** `merchantId`, `dateUtc` | One reconciliation report per merchant per UTC day; idempotent re-runs ([P006](../prds/P006-daily-pos-reconciliation.md) AC4) |
| `reconciliation_discrepancies` | `{ merchantId: 1, dateUtc: 1, externalOrderId: 1 }` | `unique: true` | **E:** `merchantId`, `dateUtc`, `externalOrderId` | Prevents duplicate discrepancy records on reconciliation re-runs ([P006](../prds/P006-daily-pos-reconciliation.md) AC4) |
| `reconciliation_discrepancies` | `{ merchantId: 1, status: 1, createdAt: -1 }` | — | **E:** `merchantId`, `status` · **S:** `createdAt` | Operator review queue for `pending_review` discrepancies |
| `outbox_jobs` | `{ status: 1, nextRunAt: 1 }` | — | **E:** `status` · **R/S:** `nextRunAt` | Worker atomic claim of due `pending` jobs ([A008](../adrs/A008-async-outbox-and-background-worker.md)) |
| `outbox_jobs` | `{ status: 1, lockedAt: 1 }` | `partialFilterExpression: { status: "processing" }` | **E:** `status` · **R:** `lockedAt` | Worker stale-lock recovery for crashed jobs ([A008](../adrs/A008-async-outbox-and-background-worker.md)) |
| `outbox_jobs` | `{ completedAt: 1 }` | `expireAfterSeconds: 604800`, `partialFilterExpression: { status: "completed" }` | **TTL:** `completedAt` | Auto-purges completed jobs after 7 days while preserving `dead_letter` jobs indefinitely |

### 4.2 Production Index & TTL Safety Rules

1. **`autoIndex: false` in Production:** Mongoose `autoIndex` MUST be disabled in production (`autoIndex: process.env.NODE_ENV !== "production"`). Automatic index creation at process boot can trigger unexpected index builds during rolling deploys. Indexes are synchronized explicitly via a dedicated deployment/migration script (`Model.syncIndexes()`).
2. **Never TTL-Delete Financial Records:** MongoDB TTL indexes are strictly prohibited on `orders`, `wallets`, `ledger_entries`, `vouchers`, `wallet_holds`, `reconciliation_reports`, and `reconciliation_discrepancies`. In particular, `wallet_holds` expiry (15 minutes) is executed by the **Background Hold Sweeper** so `wallets.heldBalanceMinor` is atomically decremented and the `released` audit state is permanently retained ([A006](../adrs/A006-money-ledger-and-wallet-hold.md)).
3. **Mandatory Query-Plan Verification (`explain()`):** Every critical POS query and Wiser aggregation pipeline must be verified with `.explain("executionStats")` in integration tests ([A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [A011](../adrs/A011-test-framework-and-integration-strategy.md)) to assert `IXSCAN`, zero unintended `COLLSCAN`, and bounded `totalDocsExamined`.

---

## 5. Transaction Boundaries & Concurrency Safety

### 5.1 Standard Transaction Configuration & Retry Policy

All multi-document financial transactions execute through a single shared platform helper (`withTransactionRetry` in `src/platform/database/transaction.helper.ts`):

- **Read Concern:** `{ level: "snapshot" }` — guarantees a consistent point-in-time snapshot across collections so concurrent reads/writes cannot observe partial balances.
- **Write Concern:** `{ w: "majority" }` — ensures commits are durably acknowledged by a majority of replica set members before returning `200` to the POS.
- **Read Preference:** `"primary"` — required by MongoDB for multi-document transactions.
- **Retry on `TransientTransactionError` / `WriteConflict` ([A006](../adrs/A006-money-ledger-and-wallet-hold.md)):**
  - MongoDB optimistic concurrency control aborts conflicting concurrent writes on the same `wallets` document with `WriteConflict` (`TransientTransactionError`).
  - `withTransactionRetry` catches errors carrying `TransientTransactionError` or `UnknownTransactionCommitResult` labels and retries the entire transaction callback up to **5 attempts** with **bounded exponential backoff + jitter** (e.g., `25ms`, `50ms`, `100ms`, `200ms`, `400ms` ± jitter).
  - Non-transient domain errors (such as `E11000` duplicate key → `409 Conflict`, or insufficient available balance → `400/422`) abort immediately without retrying.
  - Every Mongoose operation inside the callback MUST receive `{ session }` explicitly.

### 5.2 Transaction Boundary Matrix

| Flow | Isolation Mechanism | Collections Touched Atomically | Concurrency / Idempotency Guard | Failure Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **`order-create`** ([P003](../prds/P003-order-sync-and-loyalty-earn.md), [A006](../adrs/A006-money-ledger-and-wallet-hold.md), [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)) | **Multi-Document ACID Transaction** (`snapshot` / `majority`) | 1. `orders` (insert)<br>2. `wallets` (upsert & `$inc currentBalanceMinor`, if `customerPhone` present & `cashbackEarnedMinor > 0`)<br>3. `ledger_entries` (insert paired `customer_wallet` credit + `merchant_liability` debit)<br>4. `outbox_jobs` (insert async event) | Unique index `{ merchantId: 1, externalOrderId: 1 }` on `orders`. | `E11000` aborts transaction and returns **`409 Conflict`** (bilingual envelope); wallet, ledger, and outbox remain untouched. |
| **`reward-redeem`** (Single-Use POS Voucher) ([P004](../prds/P004-reward-redemption-and-wallet-hold.md), [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)) | **Single-Document Atomic Guard** (`findOneAndUpdate`) *(or Multi-Doc Tx if emitting an `outbox_jobs` event atomically)* | 1. `vouchers` (`findOneAndUpdate` filter: `{ merchantId, code, status: "active", expiresAt: { $gt: now } }` → `$set: { status: "redeemed", redeemedAt: now }`) | MongoDB document-level write lock ensures at most **one** concurrent caller matches `status: "active"`. | Winning caller returns **`200`**; concurrent losers, expired, used, wrong-merchant, or non-existent codes return an intentionally **vague `404`** (anti-enumeration). |
| **`wallet-hold` — Place Hold (`held`)** ([P004](../prds/P004-reward-redemption-and-wallet-hold.md), [A006](../adrs/A006-money-ledger-and-wallet-hold.md), [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md)) | **Multi-Document ACID Transaction** (`snapshot` / `majority`) | 1. `wallet_holds` (insert `status: "held"`, `expiresAt: now + 15m`)<br>2. `wallets` (conditional `findOneAndUpdate` with `$expr: { $gte: [{ $subtract: ["$currentBalanceMinor", "$heldBalanceMinor"] }, amountMinor] }` → `$inc: { heldBalanceMinor: amountMinor }`) | Unique index `{ merchantId: 1, idempotencyKey: 1 }` on `wallet_holds` + atomic available-balance check prevents negative `availableBalanceMinor`. | Duplicate `Idempotency-Key` returns the original recorded hold result without double-holding. Insufficient available balance aborts and rejects. `WriteConflict` retries cleanly. |
| **`wallet-hold` — Confirm (`held → completed`)** ([P004](../prds/P004-reward-redemption-and-wallet-hold.md), [A006](../adrs/A006-money-ledger-and-wallet-hold.md)) | **Multi-Document ACID Transaction** (`snapshot` / `majority`) | 1. `wallet_holds` (guarded transition `status: "held" → "completed"`)<br>2. `wallets` (`$inc: { currentBalanceMinor: -amountMinor, heldBalanceMinor: -amountMinor }`)<br>3. `ledger_entries` (insert paired `customer_wallet` debit + `merchant_liability` credit)<br>4. `outbox_jobs` (optional async event) | Guarded filter `{ _id, merchantId, status: "held" }` prevents double-completion or race with the 15-minute sweeper. | If already `completed`, return idempotent success; if already `released`, reject cleanly without touching `wallets` or `ledger_entries`. |
| **`wallet-hold` — Release (`held → released`)** (POS Cancel or 15m Sweeper) ([P004](../prds/P004-reward-redemption-and-wallet-hold.md), [A006](../adrs/A006-money-ledger-and-wallet-hold.md)) | **Multi-Document ACID Transaction** (`snapshot` / `majority`) | 1. `wallet_holds` (guarded transition `status: "held" → "released"`, `releaseReason`)<br>2. `wallets` (`$inc: { heldBalanceMinor: -amountMinor }`) | Guarded filter `{ _id, merchantId, status: "held" }` prevents double-release or race with confirmation. | Restores `availableBalanceMinor` with **zero** debit ledger entry and no change to `currentBalanceMinor`. |
| **`order-update`** (Reconciliation-Approved Adjustment) ([P006](../prds/P006-daily-pos-reconciliation.md), [A009](../adrs/A009-observability-and-safe-data-correction.md)) | **Multi-Document ACID Transaction** (`snapshot` / `majority`) | 1. `reconciliation_discrepancies` (guarded `pending_review → resolved`)<br>2. `orders` (update `status` e.g. `closed → voided \| refunded` when applicable)<br>3. `wallets` (`$inc: { currentBalanceMinor: adjustmentMinor }`)<br>4. `ledger_entries` (append paired compensating entries `type: "reconciliation_adjustment"`, referencing `reportId`) | Guarded filter `{ _id, merchantId, status: "pending_review" }` prevents duplicate adjustments on repeated operator approvals. | Original `ledger_entries` are **never** updated or deleted; accounting invariant (`sum == 0` per `transactionGroupId`) is preserved. |

---

## 6. Open Questions

None — all open questions resolved:
- **Scope of `order-update`:** Scoped strictly to **reconciliation-approved order status updates and compensating ledger adjustments** ([P006](../prds/P006-daily-pos-reconciliation.md), [A009](../adrs/A009-observability-and-safe-data-correction.md)).
- **Rate-Limiting Store (`A007`):** **In-memory sliding window** for the MVP (no MongoDB `rate_limit_windows` collection).
- **`outbox_jobs` Completed-Job TTL:** Partial TTL index on `completedAt` (`expireAfterSeconds: 604800`, `partialFilterExpression: { status: "completed" }`), retaining `dead_letter` jobs indefinitely for inspection and manual replay.
