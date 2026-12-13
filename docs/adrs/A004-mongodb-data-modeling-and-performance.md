# A004: MongoDB Multi-Tenant Indexing, Aggregations & Query-Plan Verification

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md), [P002](../prds/P002-menu-sync.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P005](../prds/P005-wiser-merchant-analytics.md)

## Context
In a multi-tenant loyalty and analytics platform, unindexed queries or poorly ordered compound indexes cause full collection scans (`COLLSCAN`) that degrade peak-hour POS traffic across all merchants. Additionally, Wiser analytics must compute Business Health, Menu Engineering, and Loyalty ROI accurately without locking or slowing live order/redemption writes.

## Decision
- **Multi-Tenant Compound Indexing (ESR Rule):** Every tenant-scoped collection leads its compound indexes with `merchantId` (Equality → Sort → Range):
  - `menu_items`: unique `{ merchantId: 1, branchId: 1, externalItemId: 1 }` and query index `{ merchantId: 1, branchId: 1, isDeleted: 1 }`.
  - `orders`: unique `{ merchantId: 1, externalOrderId: 1 }` (enforces `409 Conflict` idempotency) and analytics index `{ merchantId: 1, completedAt: -1, branchId: 1 }`.
  - `wallets`: unique `{ merchantId: 1, customerPhone: 1 }`.
  - `ledger_entries`: `{ merchantId: 1, customerPhone: 1, createdAt: -1 }` and `{ merchantId: 1, referenceId: 1, type: 1 }`.
  - `vouchers`: unique `{ merchantId: 1, code: 1 }`.
  - `wallet_holds`: unique `{ merchantId: 1, idempotencyKey: 1 }` and sweeper index `{ status: 1, expiresAt: 1 }`.
  - `daily_analytics`: unique `{ merchantId: 1, dateUtc: 1, branchId: 1 }`.
- **Dedicated Wiser Aggregation Pipelines:** Implement Wiser reports using dedicated MongoDB Aggregation Pipelines that always start with `$match` on `{ merchantId, ... }` to leverage compound indexes, combining pre-aggregated `daily_analytics` for completed UTC days with targeted live aggregation for the current UTC day.
- **Query-Plan Verification (`explain()`):** Every critical POS query and Wiser aggregation pipeline must be verified with `.explain("executionStats")` to confirm `IXSCAN` (zero unintended `COLLSCAN`) and bounded `totalDocsExamined`.

## Alternatives Considered
1. **Single-Field Indexes Only:** Rejected because MongoDB index intersection is unreliable for multi-tenant range/sort queries and frequently falls back to `COLLSCAN`.
2. **Real-Time Aggregation Over Raw Orders for All Historical Ranges:** Rejected because multi-month queries during Thursday/Friday dinner peaks would compete with live POS writes.

## Consequences
- **Positive:** Predictable low-latency reads and writes under multi-tenant load; provable query performance via `explain()`; clean separation between historical rollups and live operational data.
- **Negative / Trade-offs:** Additional index storage overhead and slightly higher write cost per insert, plus a daily rollup job to maintain `daily_analytics`.

## Open Questions
None.
