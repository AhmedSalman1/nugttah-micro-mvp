# A003: Database & ODM (MongoDB 8 Replica Set + Mongoose 8)

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P004](../prds/P004-reward-redemption-and-wallet-hold.md), [P005](../prds/P005-wiser-merchant-analytics.md)

## Context
Nugttah's production data layer runs on MongoDB and Mongoose. Our Micro-MVP requires multi-document ACID transactions (e.g., recording an order, appending double-entry ledger records, updating wallet balance, and writing an outbox job atomically), flexible catalog schemas for POS menus, and expressive aggregation pipelines for Wiser analytics.

## Decision
- **Database:** Use **MongoDB 8** running in Docker Compose as a **single-node Replica Set** (`rs0`) so multi-document ACID transactions work identically in local development, integration tests, and production-like environments.
- **ODM:** Use **Mongoose 8** with strict schema definitions, explicit TypeScript interfaces, `strictQuery: true`, and explicit session propagation (`ClientSession`) across repository methods that participate in transactions.

## Alternatives Considered
1. **Standalone MongoDB 8 (no Replica Set):** Rejected immediately because MongoDB requires a Replica Set (or sharded cluster) to support multi-document ACID transactions.
2. **PostgreSQL + Prisma/Drizzle:** Strong for relational ledgers, but rejected because the project intentionally mirrors Nugttah's actual MongoDB/Mongoose stack and Aggregation Pipeline requirements.
3. **Native MongoDB Node Driver without Mongoose:** Lighter, but Mongoose 8 matches Nugttah's codebase and provides schema enforcement, middleware hooks, and structured modeling.

## Consequences
- **Positive:** Full ACID transaction support for financial consistency; direct alignment with Nugttah's production stack; rich aggregation framework for Wiser.
- **Negative / Trade-offs:** Requires Replica Set initialization in local Docker Compose (addressed in [A014](./A014-docker-replica-set-initialization.md)) and disciplined `ClientSession` passing in transactional flows.

## Open Questions
None.
