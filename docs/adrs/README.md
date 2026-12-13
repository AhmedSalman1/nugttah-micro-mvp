# Nugttah Micro-MVP — Architecture Decision Records (ADRs)

This folder contains the technical architecture decisions for the **Nugttah Micro-MVP**, aligned 100% with the approved business requirements in [docs/prds](../prds/README.md) and **Nugttah POS Integration Guide v2.1**.

Each ADR documents **one independent technical decision** using a consistent structure (`Status`, `Context`, `Decision`, `Alternatives Considered`, `Consequences`, `Open Questions`), keeping the architecture open for future ADRs.

## ADR Index

| ID | Title | Status |
| :--- | :--- | :--- |
| [A001](./A001-runtime-and-language.md) | Runtime & Language (Node.js 24 LTS + TypeScript 5) | Accepted |
| [A002](./A002-http-and-validation.md) | HTTP Framework, Validation & Response Envelope (Express 5 + Zod 4) | Accepted |
| [A003](./A003-database-and-odm.md) | Database & ODM (MongoDB 8 Replica Set + Mongoose 8) | Accepted |
| [A004](./A004-mongodb-data-modeling-and-performance.md) | MongoDB Multi-Tenant Indexing, Aggregations & Query-Plan Verification | Accepted |
| [A005](./A005-architecture-style.md) | Modular Monolith Architecture | Accepted |
| [A006](./A006-money-ledger-and-wallet-hold.md) | Money Precision, Append-Only Double-Entry Ledger & Wallet Hold State Machine | Accepted |
| [A007](./A007-idempotency-rate-limiting-and-menu-sync.md) | Idempotency, Voucher Rate Limiting & Upsert-Only Menu Sync | Accepted |
| [A008](./A008-async-outbox-and-background-worker.md) | MongoDB Transactional Outbox & Background Worker | Accepted |
| [A009](./A009-observability-and-safe-data-correction.md) | Structured Logging & Safe Financial Data Remediation | Accepted |
| [A010](./A010-authentication-boundary.md) | Authentication Boundary (`x-pos-token` vs Partner Analytics Auth) | Accepted |
| [A011](./A011-test-framework-and-integration-strategy.md) | Test Framework & MongoDB Integration Test Strategy | Accepted |
| [A012](./A012-structured-logger-library.md) | Structured Logger Library | Accepted |
| [A013](./A013-typescript-runner-and-build-tooling.md) | TypeScript Dev Runner & Build Tooling | Accepted |
| [A014](./A014-docker-replica-set-initialization.md) | Docker Compose MongoDB 8 Replica Set Initialization | Accepted |
