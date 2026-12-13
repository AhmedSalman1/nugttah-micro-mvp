# A005: Modular Monolith Architecture

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md), [P002](../prds/P002-menu-sync.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P004](../prds/P004-reward-redemption-and-wallet-hold.md), [P005](../prds/P005-wiser-merchant-analytics.md), [P006](../prds/P006-daily-pos-reconciliation.md)

## Context
The system spans five distinct domain capabilities—POS menu synchronization, order recording, wallet/voucher ledger management, Wiser analytics, and daily reconciliation—while sharing strong transactional boundaries (e.g., order creation + ledger credit + outbox enqueue in one ACID transaction).

## Decision
- **Architecture Style:** Build a **Modular Monolith** organized by domain modules with strict internal boundaries:
  - `pos-sync` (menu upsert synchronization & sync audits)
  - `orders` (POS order ingestion, duplicate detection, cashback trigger)
  - `wallet-ledger` (vouchers, wallets, append-only double-entry ledger, hold state machine)
  - `wiser-analytics` (daily rollups & Wiser report pipelines)
  - `reconciliation` (daily POS summary comparison, discrepancy review, compensating adjustments)
  - Shared `platform` / `shared` kernel (auth middleware, money conversion, bilingual error envelope, logger, outbox runner)
- **Module Boundaries:** Modules communicate through explicit service interfaces rather than reaching directly into another module's Mongoose models.
- **Scaling Path:** Stateless API instances scale horizontally behind a load balancer (`N` containers), with future regional sharding (e.g., KSA vs KWT/UAE deployments) possible from the same codebase without premature microservices.

## Alternatives Considered
1. **Microservices (separate deployable services per domain):** Rejected for MVP because distributed transactions across `orders` and `wallet-ledger` add saga complexity, operational overhead, and network latency without solving an MVP bottleneck.
2. **Flat Layered Architecture (`controllers/`, `models/`, `services/` without domain boundaries):** Rejected because cross-cutting changes quickly turn into tight coupling and make future extraction harder.

## Consequences
- **Positive:** Single deployable unit, fast local development, native single-database ACID transactions, and clean domain boundaries that can be extracted later if scale demands it.
- **Negative / Trade-offs:** Requires code-review discipline to keep module boundaries clean and prevent cross-module model imports.

## Open Questions
None.
