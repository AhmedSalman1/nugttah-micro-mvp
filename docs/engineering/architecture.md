# Nugttah Micro-MVP — System Architecture

- **Status:** Approved (Aligned with Approved PRDs `P001`–`P006` and ADRs `A001`–`A014`)
- **Runtime & Stack:** Node.js 24 LTS, TypeScript 5, Express 5, Zod 4, MongoDB 8 Replica Set (`rs0`), Mongoose 8, Pino 9 (`pino-http` 10), Vitest 3 + Supertest 7, `tsx` 4 + `tsc`
- **Architecture Style:** Modular Monolith with MongoDB Transactional Outbox & Background Worker ([A005](../adrs/A005-architecture-style.md), [A008](../adrs/A008-async-outbox-and-background-worker.md))

---

## 1. Traceability to Approved PRDs & ADRs

| Concern | Governing PRDs | Governing ADRs |
| :--- | :--- | :--- |
| Runtime, Language & Build | [P001](../prds/P001-merchant-isolation-and-currency.md) | [A001](../adrs/A001-runtime-and-language.md), [A013](../adrs/A013-typescript-runner-and-build-tooling.md) |
| HTTP, Validation & Bilingual Envelope | [P001](../prds/P001-merchant-isolation-and-currency.md)–[P004](../prds/P004-reward-redemption-and-wallet-hold.md) | [A002](../adrs/A002-http-and-validation.md) |
| Database, Indexing & Replica Set | [P001](../prds/P001-merchant-isolation-and-currency.md)–[P005](../prds/P005-wiser-merchant-analytics.md) | [A003](../adrs/A003-database-and-odm.md), [A004](../adrs/A004-mongodb-data-modeling-and-performance.md), [A014](../adrs/A014-docker-replica-set-initialization.md) |
| Modular Monolith & Boundaries | [P001](../prds/P001-merchant-isolation-and-currency.md)–[P006](../prds/P006-daily-pos-reconciliation.md) | [A005](../adrs/A005-architecture-style.md) |
| Money Precision, Ledger & Holds | [P001](../prds/P001-merchant-isolation-and-currency.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P004](../prds/P004-reward-redemption-and-wallet-hold.md) | [A006](../adrs/A006-money-ledger-and-wallet-hold.md) |
| Idempotency, Rate Limits & Menu Sync | [P002](../prds/P002-menu-sync.md)–[P004](../prds/P004-reward-redemption-and-wallet-hold.md) | [A007](../adrs/A007-idempotency-rate-limiting-and-menu-sync.md) |
| Async Outbox & Background Worker | [P003](../prds/P003-order-sync-and-loyalty-earn.md)–[P006](../prds/P006-daily-pos-reconciliation.md) | [A008](../adrs/A008-async-outbox-and-background-worker.md) |
| Observability & Safe Remediation | [P001](../prds/P001-merchant-isolation-and-currency.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P006](../prds/P006-daily-pos-reconciliation.md) | [A009](../adrs/A009-observability-and-safe-data-correction.md), [A012](../adrs/A012-structured-logger-library.md) |
| Authentication Boundaries | [P001](../prds/P001-merchant-isolation-and-currency.md), [P005](../prds/P005-wiser-merchant-analytics.md), [P006](../prds/P006-daily-pos-reconciliation.md) | [A010](../adrs/A010-authentication-boundary.md) |
| Verification & Integration Testing | [P001](../prds/P001-merchant-isolation-and-currency.md)–[P006](../prds/P006-daily-pos-reconciliation.md) | [A011](../adrs/A011-test-framework-and-integration-strategy.md) |

---

## 2. C4 Architecture Diagrams

### 2.1 Level 1 — System Context

Shows the external actors and simulated feeds interacting with the **Nugttah Micro-MVP Platform**. Customer mobile apps, Partner Portal UI, full RBAC UI, and live Foodics/payment-gateway integrations are explicitly out of scope for the MVP.

```mermaid
flowchart TB
    POS["External System: Merchant POS Terminal<br/>(Branch POS Integration — POS Guide v2.1)"]
    Partner["Person: Merchant Partner / Analyst<br/>(Simulated Partner Portal Consumer)"]
    Operator["Person: Nugttah Ops / Finance Operator<br/>(Reconciliation Reviewer)"]
    PosFeed["External Feed: Simulated Daily POS Summary<br/>(Closed / Voided / Refunded 24h Feed)"]

    Nugttah["Software System: Nugttah Micro-MVP<br/>Multi-tenant POS Sync, Closed-Loop Loyalty Wallet,<br/>Wiser Analytics & Daily Reconciliation"]

    POS -->|"HTTPS JSON + x-pos-token<br/>menu-push, order-create, reward-check,<br/>reward-redeem, wallet check/hold/confirm/release"| Nugttah
    Partner -->|"HTTPS JSON + Partner Auth<br/>Wiser Business Health, Menu Engineering, Loyalty ROI"| Nugttah
    Operator -->|"HTTPS JSON + Operator Partner Auth<br/>Inspect reconciliation reports & approve adjustments"| Nugttah
    PosFeed -->|"Daily 24h POS summary input<br/>(per merchant)"| Nugttah
```

---

### 2.2 Level 2 — Containers

Infrastructure is intentionally minimal (**no Redis, RabbitMQ, or SQS** in MVP per [A008](../adrs/A008-async-outbox-and-background-worker.md)): two stateless Node.js 24 processes backed by a single MongoDB 8 Replica Set (`rs0`) bootstrapped by a one-shot `mongo-init` sidecar ([A014](../adrs/A014-docker-replica-set-initialization.md)).

```mermaid
flowchart TB
    POS["Merchant POS Terminals"]
    Partner["Merchant Partners & Ops Operators"]

    subgraph Platform["Nugttah Micro-MVP System Boundary"]
        API["Container: Express 5 API Server<br/>Node.js 24 LTS + TypeScript 5 + Zod 4 + Pino 9<br/>Stateless HTTP ingress; scales horizontally (N instances)"]
        Worker["Container: Background Worker<br/>Node.js 24 LTS + TypeScript 5 + Pino 9<br/>Outbox Consumer, Hold Sweeper, Wiser Rollups, Daily Reconciliation"]
        DB[("Container: MongoDB 8 Replica Set (rs0)<br/>Mongoose 8 ODM<br/>ACID Transactions, Append-Only Ledger,<br/>Transactional Outbox & Aggregations")]
        Init["Sidecar: mongo-init (One-Shot)<br/>Idempotent rs.initiate() on startup; exits 0"]
    end

    POS -->|"HTTPS JSON (x-pos-token)"| API
    Partner -->|"HTTPS JSON (Partner Auth)"| API
    API -->|"Mongoose 8 / ACID Transactions<br/>Domain writes + outbox_jobs enqueue"| DB
    Worker -->|"Atomic findOneAndUpdate claim<br/>Scheduled sweeps, rollups & reconciliation"| DB
    Init -.->|"Bootstrap rs0 once"| DB
```

---

### 2.3 Level 3 — Components (Modular Monolith)

Inside the single codebase, business capabilities are partitioned into **five domain modules** plus a **shared platform kernel** ([A005](../adrs/A005-architecture-style.md)). Both the Express API and the Background Worker invoke domain capabilities through each module's public `index.ts` facade.

```mermaid
flowchart TB
    subgraph Ingress["Process Entry Points"]
        HTTP["Express 5 HTTP Router<br/>(POS Routes & Partner Routes)"]
        Loop["Background Worker Scheduler & Outbox Loop"]
    end

    subgraph Modules["Domain Modules (Public index.ts Facades Only)"]
        PosSync["Component: pos-sync<br/>Upsert-only branch menu bulkWrite<br/>& sync audit logging"]
        Orders["Component: orders<br/>POS order ingestion, 409 idempotency,<br/>net-paid cashback trigger"]
        Wallet["Component: wallet-ledger<br/>Single-use vouchers, closed-loop wallets,<br/>double-entry ledger & 15m hold state machine"]
        Wiser["Component: wiser-analytics<br/>Daily UTC rollups & hybrid live/historical<br/>aggregation pipelines"]
        Recon["Component: reconciliation<br/>2-step daily POS audit, discrepancy flagging<br/>& approved adjustment workflow"]
    end

    subgraph Kernel["Shared Platform Kernel (src/platform/)"]
        Auth["Auth Middlewares<br/>(x-pos-token vs Partner Auth)"]
        Money["Money Precision Utility<br/>(Decimal ↔ Integer Minor Units: SAR/KWD/AED)"]
        Envelope["Bilingual Envelope & Global Error Handler<br/>({ statusCode, message: { en, ar }, data })"]
        Obs["Structured Logger & Context<br/>(Pino 9 + pino-http + AsyncLocalStorage)"]
        RateLimit["Rate Limiter<br/>(In-memory sliding window:<br/>per-voucher & merchant throttling)"]
        Tx["MongoDB Transaction & Outbox Helpers<br/>(TransientTransactionError retry + enqueue)"]
    end

    DB[("MongoDB 8 Replica Set (rs0)")]

    HTTP --> PosSync
    HTTP --> Orders
    HTTP --> Wallet
    HTTP --> Wiser
    HTTP --> Recon

    Loop --> Wallet
    Loop --> Wiser
    Loop --> Recon

    Orders -->|"Public facade:<br/>creditCashback(txSession)"| Wallet
    Recon -->|"Public facade:<br/>readOrdersByDateRange()"| Orders
    Recon -->|"Public facade:<br/>recordAdjustment(txSession)"| Wallet

    PosSync --> Kernel
    Orders --> Kernel
    Wallet --> Kernel
    Wiser --> Kernel
    Recon --> Kernel

    PosSync --> DB
    Orders --> DB
    Wallet --> DB
    Wiser --> DB
    Recon --> DB
```

---

## 3. Layered Architecture & Module Boundary Rules

### 3.1 Request Lifecycle Inside Each Module

Every HTTP request flows through a strict, predictable pipeline ([A002](../adrs/A002-http-and-validation.md), [A009](../adrs/A009-observability-and-safe-data-correction.md), [A010](../adrs/A010-authentication-boundary.md), [A012](../adrs/A012-structured-logger-library.md)). Express 5 natively forwards rejected promises from `async` handlers directly to the Global Error Handler with zero wrapper boilerplate.

```mermaid
flowchart LR
    Req["Incoming HTTP Request"]
    MW1["1. Request ID & Logger<br/>(pino-http + AsyncLocalStorage<br/>secret redaction)"]
    MW2["2. Rate Limiter<br/>(In-memory sliding window:<br/>merchant & per-voucher 5/5s or 1/5s)"]
    MW3["3. Auth Middleware<br/>(x-pos-token OR Partner Auth<br/>injects req.merchant / operator)"]
    MW4["4. Zod 4 Validation<br/>(body, params, query, headers<br/>+ currency decimal precision)"]
    Ctrl["Controller<br/>(*.controller.ts)<br/>Maps HTTP ↔ Domain DTO"]
    Svc["Service<br/>(*.service.ts)<br/>Pure Business Logic,<br/>Transactions & Outbox"]
    Repo["Repository / Model<br/>(*.repository.ts / *.model.ts)<br/>Mongoose 8 Queries &<br/>ClientSession Propagation"]
    Err["Global Error Handler<br/>Maps AppError / Zod / E11000<br/>→ Bilingual { en, ar } Envelope"]
    Res["HTTP JSON Response<br/>200 / 400 / 401 / 404 / 409 / 429"]

    Req --> MW1 --> MW2 --> MW3 --> MW4 --> Ctrl --> Svc --> Repo
    Repo --> Svc --> Ctrl --> Res
    MW2 -.->|"429"| Err
    MW3 -.->|"401"| Err
    MW4 -.->|"400"| Err
    Ctrl -.->|"throws"| Err
    Svc -.->|"throws AppError"| Err
    Repo -.->|"throws E11000 / DB err"| Err
    Err --> Res
```

### 3.2 Strict Intra-Module Dependency Rules

Dependencies inside any module MUST point strictly downward:

```text
*.routes.ts ──► *.schema.ts (Zod 4 DTOs)
     │
     ▼
*.controller.ts ──► *.service.ts ──► *.repository.ts ──► *.model.ts
```

1. **Routes (`*.routes.ts`):** Wire HTTP verb/path, auth middleware, rate-limit middleware, Zod validation middleware, and controller method. Contain zero business logic.
2. **Schemas (`*.schema.ts`):** Define Zod 4 runtime schemas for `body`, `params`, `query`, and `headers`, and export inferred TypeScript DTOs (`z.infer<typeof ...>`). Single source of truth for validation and static types.
3. **Controllers (`*.controller.ts`):** Extract validated DTOs and `req.merchant` (never reading `merchantId` from `req.body`), call the module service, convert internal minor units back to decimal currency values at the POS boundary ([A006](../adrs/A006-money-ledger-and-wallet-hold.md)), and format the unified `{ statusCode, message: { en, ar }, data }` envelope. Controllers MUST NOT import Mongoose models or repositories.
4. **Services (`*.service.ts`):** Framework-agnostic domain logic. Services MUST NOT import `express` (`Request`, `Response`, `NextFunction`). Services orchestrate domain invariants, minor-unit math, MongoDB transactions (via the shared retry helper), outbox enqueuing, and cross-module facade calls.
5. **Repositories (`*.repository.ts`):** Encapsulate all Mongoose 8 queries, `bulkWrite` operations, `findOneAndUpdate` atomic guards, and aggregation pipelines. Every method participating in a transaction accepts an optional `session?: ClientSession` and passes it explicitly to Mongoose. Every tenant-scoped query MUST require `merchantId` as a mandatory parameter.
6. **Models (`*.model.ts`):** Define strict Mongoose 8 schemas, TypeScript document interfaces, and index declarations (with `autoIndex: false` in production). Models MUST NOT import services or controllers.

### 3.3 Inter-Module Boundary Rules

To preserve clean Modular Monolith boundaries ([A005](../adrs/A005-architecture-style.md)) and keep future service extraction possible:

1. **No Deep Cross-Module Imports:** A module MUST NEVER import internal files from another module (e.g., `orders` cannot import `../wallet-ledger/wallet.model.ts` or `../wallet-ledger/wallet.repository.ts`).
2. **Public `index.ts` Facade Only:** Every module exposes its public contract (router registration + explicitly exported service facade methods and public types) exclusively through `src/modules/<module>/index.ts`.
3. **No Circular Dependencies:** Inter-module dependencies MUST form a Directed Acyclic Graph (DAG):
   - `pos-sync` → *(none)*
   - `wallet-ledger` → *(none)*
   - `orders` → `wallet-ledger` (cashback credit inside `order-create` transaction)
   - `wiser-analytics` → *(reads `daily_analytics` and invokes read-only facade/aggregation hooks if needed; never mutates `orders` or `wallet-ledger`)*
   - `reconciliation` → `orders` (read-only order comparison), `wallet-ledger` (approved compensating adjustment ledger entry)
   - All modules may import from `src/platform/` (the shared kernel); `src/platform/` MUST NEVER import from any domain module.
4. **Transactional Session Passing Across Facades:** When a cross-module use case requires ACID atomicity (e.g., `orders` crediting cashback via `wallet-ledger`, or `reconciliation` recording an approved adjustment via `wallet-ledger`), the initiating service opens the MongoDB session/transaction via the shared retry helper and passes `session: ClientSession` explicitly into the target module's facade method.

### 3.4 Directory Structure & File Naming Conventions

```text
src/
├── app.ts                          # Express 5 app assembly, global middlewares, module route mounting, error handler
├── server.ts                       # API process entry point (MongoDB connect + graceful shutdown)
├── worker.ts                       # Background Worker process entry point (outbox loop + periodic jobs)
├── platform/                       # Shared kernel (zero imports from src/modules/*)
│   ├── auth/
│   │   ├── pos-auth.middleware.ts
│   │   └── partner-auth.middleware.ts
│   ├── config/
│   │   └── env.ts                  # Zod-validated environment configuration
│   ├── database/
│   │   ├── mongo.client.ts         # Mongoose 8 connection (strictQuery: true, autoIndex: false in prod)
│   │   └── transaction.helper.ts   # withTransactionRetry (snapshot/majority + TransientTransactionError backoff)
│   ├── errors/
│   │   ├── app-error.ts            # Domain error classes with bilingual { en, ar } messages & HTTP status codes
│   │   └── error-handler.middleware.ts
│   ├── http/
│   │   ├── envelope.ts             # { statusCode, message: { en, ar }, data } builder
│   │   ├── validate.middleware.ts  # Zod 4 request validation middleware
│   │   └── rate-limit.middleware.ts
│   ├── logging/
│   │   ├── logger.ts               # Pino 9 instance with secret redaction & AsyncLocalStorage mixin
│   │   └── request-context.middleware.ts
│   ├── money/
│   │   └── minor-units.ts          # Scale-safe decimal ↔ integer minor units (SAR:2, KWD:3, AED:2)
│   └── outbox/
│       ├── outbox.model.ts
│       ├── outbox.repository.ts
│       └── outbox.runner.ts
└── modules/
    ├── pos-sync/
    │   ├── index.ts                # Public facade & router export
    │   ├── menu-sync.routes.ts
    │   ├── menu-sync.schema.ts
    │   ├── menu-sync.controller.ts
    │   ├── menu-sync.service.ts
    │   ├── menu-item.repository.ts
    │   ├── menu-item.model.ts
    │   └── menu-sync-audit.model.ts
    ├── orders/
    │   ├── index.ts
    │   ├── order.routes.ts
    │   ├── order.schema.ts
    │   ├── order.controller.ts
    │   ├── order.service.ts
    │   ├── order.repository.ts
    │   └── order.model.ts
    ├── wallet-ledger/
    │   ├── index.ts
    │   ├── reward.routes.ts
    │   ├── reward.schema.ts
    │   ├── reward.controller.ts
    │   ├── voucher.service.ts
    │   ├── wallet.service.ts
    │   ├── ledger.service.ts
    │   ├── voucher.repository.ts
    │   ├── wallet.repository.ts
    │   ├── wallet-hold.repository.ts
    │   ├── ledger.repository.ts
    │   ├── voucher.model.ts
    │   ├── wallet.model.ts
    │   ├── wallet-hold.model.ts
    │   └── ledger-entry.model.ts
    ├── wiser-analytics/
    │   ├── index.ts
    │   ├── wiser.routes.ts
    │   ├── wiser.schema.ts
    │   ├── wiser.controller.ts
    │   ├── wiser.service.ts
    │   ├── wiser-rollup.service.ts
    │   ├── daily-analytics.repository.ts
    │   └── daily-analytics.model.ts
    └── reconciliation/
        ├── index.ts
        ├── reconciliation.routes.ts
        ├── reconciliation.schema.ts
        ├── reconciliation.controller.ts
        ├── reconciliation.service.ts
        ├── reconciliation.repository.ts
        ├── reconciliation-report.model.ts
        └── reconciliation-discrepancy.model.ts
```

---

## 4. Separation of Authentication Middlewares

Per [A010](../adrs/A010-authentication-boundary.md) and [P001](../prds/P001-merchant-isolation-and-currency.md), POS terminal traffic and Partner/Operator traffic are strictly separated at the middleware layer so a compromised branch POS terminal can never read Wiser financial reports or approve reconciliation adjustments.

| Dimension | POS Webhook Auth (`posAuthMiddleware`) | Partner & Operator Auth (`partnerAuthMiddleware`) |
| :--- | :--- | :--- |
| **Protected Surfaces** | `pos-sync` (`menu-push`), `orders` (`order-create`), `wallet-ledger` (`reward-check`, `reward-redeem`, wallet balance/hold/confirm/release) | `wiser-analytics` (Business Health, Menu Engineering, Loyalty ROI), `reconciliation` (view reports, approve discrepancies) |
| **Credential Header** | `x-pos-token` | `Authorization: Bearer <token>` (or dedicated Partner API key header) |
| **Storage & Verification** | SHA-256 hash stored on `merchants` (never plaintext); verified via constant-time comparison (`crypto.timingSafeEqual`) | Hashed Partner API key / signed bearer token scoped to `merchantId` or `operator` role (no full login/RBAC UI in MVP) |
| **Zero-Downtime Rotation** | Supports `posTokenHash` (active) + `previousPosTokenHash` with `previousPosTokenExpiresAt` grace window | Rotatable independently of POS terminal credentials |
| **Context Injection** | Injects `req.merchant = { merchantId, currency, cashbackRateBps, ... }` and binds `merchantId` into `AsyncLocalStorage` | Injects `req.partner = { merchantId, role: "merchant_partner" \| "ops_operator" }` and binds `merchantId` into `AsyncLocalStorage` |
| **Tenant Isolation Rule** | Downstream services strictly use `req.merchant.merchantId`; any client-supplied `merchantId` in body/query is ignored or rejected | Merchant partners can only query their own `merchantId`; discrepancy approval requires `ops_operator` role |
| **Failure Response** | `401 Unauthorized` with exact POS Guide v2.1 bilingual `{ statusCode: 401, message: { en, ar }, data: null }` | `401 Unauthorized` / `403 Forbidden` in the same bilingual envelope |
| **Log Redaction ([A012](../adrs/A012-structured-logger-library.md))** | `req.headers["x-pos-token"]` redacted by Pino | `req.headers.authorization` redacted by Pino |

---

## 5. Background Worker Responsibilities

The Background Worker (`src/worker.ts`) runs as a separate Node.js 24 process sharing the same Modular Monolith codebase and MongoDB 8 Replica Set ([A008](../adrs/A008-async-outbox-and-background-worker.md)). It isolates asynchronous and batch workloads so they never degrade peak-hour POS latency.

| Responsibility | Trigger Mechanism | Core Behavior & Safety Guarantees |
| :--- | :--- | :--- |
| **1. Outbox Consumer** | Continuous polling loop on `outbox_jobs` (`{ status: "pending", nextRunAt: { $lte: now } }`) | • **Atomic Claim:** `findOneAndUpdate` sets `status: "processing"`, `lockedAt: now`, `workerId`.<br>• **Retry & Backoff:** On failure, increments `attempts` and reschedules `nextRunAt` with exponential backoff + jitter.<br>• **Stale-Lock Recovery:** Reclaims jobs stuck in `processing` past the lock timeout (self-healing after worker crash).<br>• **Dead-Letter Queue (DLQ):** After `maxAttempts`, transitions to `dead_letter` with `lastError` preserved for inspection and manual replay.<br>• **Correlation:** Restores `requestId`, `merchantId`, `branchId`, `idempotencyKey`, and `jobId` into `AsyncLocalStorage` for structured Pino logs ([A009](../adrs/A009-observability-and-safe-data-correction.md)). |
| **2. Wallet Hold Sweeper** | Periodic interval scheduler (e.g., every 30–60s) querying `wallet_holds` via `{ status: 1, expiresAt: 1 }` | • Finds holds where `status: "held"` and `expiresAt <= now` (15-minute expiry per [P004](../prds/P004-reward-redemption-and-wallet-hold.md)).<br>• Inside a MongoDB ACID transaction (with `TransientTransactionError` retry), transitions `held → released` (`releaseReason: "expired"`, `releasedAt: now`) and decrements `wallets.heldBalanceMinor`.<br>• **Never** writes a debit ledger entry and **never** alters `currentBalanceMinor`. |
| **3. Wiser Daily Rollups** | Scheduled UTC end-of-day job (and idempotent backfill trigger) | • Aggregates completed UTC days from `orders` and `ledger_entries` per `{ merchantId, dateUtc, branchId }` into `daily_analytics` via idempotent upsert.<br>• Enables hybrid Wiser reporting ([P005](../prds/P005-wiser-merchant-analytics.md)): completed historical UTC days read from `daily_analytics`, while the in-progress current UTC day runs a bounded live aggregation. |
| **4. Daily POS Reconciliation** | Scheduled daily job per merchant (consuming the simulated POS 24h summary feed per [P006](../prds/P006-daily-pos-reconciliation.md)) | • **Step 1 (Fast Summary Check):** Compares aggregate order count, gross sales, voided, and refunded totals. If exact match, persists `reconciliation_reports` as `matched` and stops.<br>• **Step 2 (Order-Level Drilldown):** Only on mismatch, compares orders by `externalOrderId` and writes `reconciliation_discrepancies` with `status: "pending_review"` (idempotently keyed by `{ merchantId, dateUtc, externalOrderId }`).<br>• **Zero Auto-Debit:** Customer wallets are never mutated during detection; adjustments occur only after operator approval via append-only compensating ledger entries ([A009](../adrs/A009-observability-and-safe-data-correction.md)). |

---

## 6. Open Questions

None — all open questions resolved:
- **Rate-Limiting Store (`A007`):** Use an **in-memory sliding window** for the MVP (isolated behind `rate-limit.middleware.ts` so a distributed store can be swapped in later without changing route or domain code).
- **Scope of `order-update`:** Scoped strictly to **reconciliation-approved order status updates and compensating ledger adjustments** ([P006](../prds/P006-daily-pos-reconciliation.md), [A009](../adrs/A009-observability-and-safe-data-correction.md)); no live POS `order-update` webhook is added to MVP.
