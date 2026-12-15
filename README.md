# Nugttah Micro-MVP

A multi-tenant backend system modeling a **POS-integrated closed-loop loyalty wallet, order sync, and merchant analytics platform** (inspired by [Nugttah](https://nugttah.com) in the MENA F&B ecosystem).

Built as a **Modular Monolith** in **Node.js 24, TypeScript, Express 5, and MongoDB 8 (Replica Set)** with strict financial integrity, idempotent POS ingestion, transactional outbox processing, and pre-aggregated merchant analytics.

---

## Key Engineering Highlights

- **Financial Integrity (Double-Entry Append-Only Ledger):** All monetary values are stored as integer minor units (e.g., halalas/fils) with explicit currency codes. Wallet mutations use an immutable append-only ledger inside MongoDB ACID transactions (`snapshot` read concern, `majority` write concern, and transient-error retry).
- **2-Phase Wallet Holds & Concurrency Control:** Supports `place -> confirm | release` wallet holds with `Idempotency-Key` protection, optimistic concurrency guards, and an automated background **Hold Sweeper** for expired holds.
- **Idempotent POS Ingestion:** Menu pushes (`SHA-256` payload hashing) and order creation (`externalOrderId` uniqueness per merchant) safely tolerate POS retries and network duplicates without double-crediting loyalty cashback.
- **Transactional Outbox & Self-Healing Analytics:** Order creation atomically writes an `order.created` outbox event in the same transaction as the order and cashback ledger entry. A dedicated background worker (`src/worker.ts`) processes outbox jobs with stale-lock recovery and triggers historical rollup self-healing when late-arriving orders land in past UTC days.
- **Strict Multi-Tenant Isolation & Auth Boundaries:** Every query, index, and API key is scoped by `merchantId` with separate POS (`x-pos-token`) and Partner (`Authorization: Bearer <partnerApiKey>`, `merchant_partner` / `ops_operator`) auth middleware plus merchant/endpoint rate limiters.
- **Bilingual API Contract:** Uniform response and error envelope returning both English (`en`) and Arabic (`ar`) messages, request correlation IDs (`X-Request-Id`), and Zod v4 runtime validation.
- **Performance-First MongoDB Modeling:** Compound indexes designed around the **ESR (Equality, Sort, Range)** rule and verified via integration tests.

---

## Architecture Overview

```mermaid
flowchart LR
  POS["POS Systems<br/>(x-pos-token)"] --> API["Express 5 HTTP API<br/>(src/server.ts)"]
  Partner["Merchant Partners<br/>(Bearer Partner Key)"] --> API

  subgraph Monolith["Modular Monolith (src/modules)"]
    PS["pos-sync<br/>Menu Push & Catalog"]
    WL["wallet-ledger<br/>Vouchers, Holds & Ledger"]
    OR["orders<br/>Order Sync & Cashback"]
    WA["wiser-analytics<br/>Business Health, Menu & ROI"]
  end

  API --> PS
  API --> WL
  API --> OR
  API --> WA

  OR -- "Facade" --> WL
  WA -- "Facade" --> OR

  PS --> DB[("MongoDB 8<br/>Replica Set rs0")]
  WL --> DB
  OR --> DB
  WA --> DB

  subgraph Worker["Background Worker (src/worker.ts)"]
    OB["OutboxRunner<br/>(order.created + stale lock recovery)"]
    HS["WalletHoldSweeper<br/>(expired hold release)"]
    WR["WiserRollupScheduler<br/>(daily UTC rollups)"]
  end

  DB <--> Worker
```

### Completed Modules (`T001`–`T007`)

| Module                | Scope                                                                                                                                            | Key Files                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| **`pos-sync`**        | Idempotent branch menu ingestion (`SHA-256` dedupe) and catalog retrieval                                                                        | `src/modules/pos-sync/`        |
| **`wallet-ledger`**   | Voucher check/redeem, wallet balance, 2-phase holds (`place`/`confirm`/`release`), append-only double-entry ledger, expired hold sweeper         | `src/modules/wallet-ledger/`   |
| **`orders`**          | Idempotent POS order creation, atomic cashback credit via `wallet-ledger` facade, transactional outbox event emission                            | `src/modules/orders/`          |
| **`wiser-analytics`** | Pre-aggregated UTC daily rollups, historical self-healing on late orders, and partner endpoints (Business Health, Menu Engineering, Loyalty ROI) | `src/modules/wiser-analytics/` |

---

## API Endpoints

### System Probes

- `GET /health` — Liveness probe
- `GET /ready` — Readiness probe (verifies MongoDB Replica Set connectivity)

### POS Integration (`/api/v1/pos` — `x-pos-token`)

- `POST /api/v1/pos/menu-push` — Idempotent branch menu upsert
- `GET /api/v1/pos/branches/:externalBranchId/menu` — Fetch synced branch menu
- `POST /api/v1/pos/reward-check` — Validate voucher eligibility
- `POST /api/v1/pos/reward-redeem` — Atomically redeem a voucher
- `POST /api/v1/pos/wallet/check` — Check customer wallet balance
- `POST /api/v1/pos/wallet/holds` — Place a temporary wallet hold (requires `Idempotency-Key`)
- `POST /api/v1/pos/wallet/holds/:holdId/confirm` — Confirm a wallet hold and post debit entry
- `POST /api/v1/pos/wallet/holds/:holdId/release` — Release an active wallet hold
- `POST /api/v1/pos/order-create` — Sync POS order, credit loyalty cashback, and enqueue `order.created` outbox event

### Merchant Partner Analytics (`/api/v1/partner/wiser` — `Authorization: Bearer <partnerApiKey>`)

- `GET /api/v1/partner/wiser/business-health` — Revenue, order volume, AOV, and period trends
- `GET /api/v1/partner/wiser/menu-engineering` — Top/bottom item performance and category mix
- `GET /api/v1/partner/wiser/loyalty-roi` — Cashback issued vs. redeemed and repeat customer uplift

### Postman Collection

Explore all 14 endpoints and the `Nugttah Local` environment in the public Postman workspace, or fork the collection directly into Postman:

[![Run in Postman](https://run.pstmn.io/button.svg)](https://god.gw.postman.com/run-collection/30055418-0de949ef-5c64-4990-8ff0-42996ef0cb97?action=collection%2Ffork&source=rip_markdown&collection-url=entityId%3D30055418-0de949ef-5c64-4990-8ff0-42996ef0cb97%26entityType%3Dcollection%26workspaceId%3Dcb9b4a1e-d765-413c-b88a-7641da1eb00e)

- **Public Workspace:** [Nugttah Micro-MVP API](https://www.postman.com/workspace/Nugttah-Micro-MVP-API~cb9b4a1e-d765-413c-b88a-7641da1eb00e/overview)
- **Local Environment:** Select `Nugttah Local` and fill in `posToken` and `partnerApiKey` printed by `npm run seed` (or inspect the versioned YAML definitions under `postman/`).

---

## Tech Stack

- **Runtime & Language:** Node.js 24 (`>=24.0.0 <25.0.0`), TypeScript 5.8 (ESM, strict mode)
- **HTTP & Validation:** Express 5, Zod 4
- **Database:** MongoDB 8 (single-node Replica Set `rs0` for ACID transactions), Mongoose 8
- **Observability:** Pino + `pino-http` structured JSON logging
- **Testing & Quality:** Vitest 3, Supertest, ESLint 9, Prettier 3, GitHub Actions CI
- **Infrastructure:** Multi-stage `Dockerfile` & `docker-compose.yml`

---

## Quick Start

### Prerequisites

- Node.js `24.x`
- Docker & Docker Compose (for MongoDB 8 Replica Set `rs0`)

### 1. Configure Environment

```bash
cp .env.example .env
```

### 2. Start MongoDB 8 Replica Set

```bash
docker compose up -d mongo mongo-init
```

### 3. Install Dependencies & Seed Local Data

```bash
npm install
npm run seed
```

`npm run seed` is idempotent and populates two GCC merchants (`SAR` and `KWD`), branches, bilingual menus, active and expired vouchers, 7 days of orders with cashback wallet balances, a confirmed wallet hold redemption, and pre-aggregated Wiser daily rollups — and prints credentials plus ready-to-paste `curl` commands to test every module immediately.

### 4. Run API & Background Worker

```bash
# Terminal 1 — HTTP API (default port 3000)
npm run dev

# Terminal 2 — Background Worker (Outbox, Hold Sweeper, Wiser Rollups)
npm run dev:worker
```

### Run Full Stack via Docker Compose

```bash
docker compose --profile app up --build
```

---

## Verification & Quality Gates

```bash
npm run typecheck         # TypeScript strict check
npm run lint              # ESLint
npm run format:check      # Prettier
npm run build             # Production build (dist/)
npm run test:unit         # Fast unit tests
npm run test:integration  # MongoDB replica-set & HTTP integration tests
npm test                  # Full test suite
```

---

## Project Documentation

The repository includes full product, architecture, and database specifications written prior to implementation:

- **PRDs (`docs/prds/`):**
  - `P001` Merchant Isolation & Currency
  - `P002` Menu Sync
  - `P003` Order Sync & Loyalty Earn
  - `P004` Reward Redemption & Wallet Hold
  - `P005` Wiser Merchant Analytics
  - `P006` Daily POS Reconciliation _(Phase 2 specification)_
- **Architecture Decision Records (`docs/adrs/`):** `A001`–`A014` covering runtime, HTTP/validation, MongoDB modeling, modular monolith boundaries, double-entry ledger, idempotency, transactional outbox, observability, auth boundaries, and Docker replica set setup.
- **Engineering Specs:**
  - `docs/engineering/architecture.md`
  - `docs/engineering/database.md`
  - `docs/engineering/tasks/T001`–`T007` (task plans, implementation logs, and code reviews)

---

## Roadmap — Phase 2 (Designed & Deferred)

- **`reconciliation` (Daily 2-Step POS Audit & Operator Approval Workflow):**
  - Fully designed in `docs/prds/P006-daily-pos-reconciliation.md`, `docs/adrs/A009-observability-and-safe-data-correction.md`, `docs/engineering/architecture.md`, and `docs/engineering/database.md`.
  - Architecture: Step 1 fast summary check against POS 24h feed -> Step 2 order-level drilldown creating idempotent `pending_review` discrepancies -> `ops_operator` approval inside a MongoDB ACID transaction updating order status and appending a `reconciliation_adjustment` ledger entry.
  - Intentionally deferred from the Micro-MVP implementation to keep scope focused after completing the core POS, Ledger, Orders, and Wiser Analytics vertical slices.
