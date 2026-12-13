# A007: Idempotency, Voucher Rate Limiting & Upsert-Only Menu Sync

- **Status:** Accepted
- **Related PRDs:** [P002](../prds/P002-menu-sync.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P004](../prds/P004-reward-redemption-and-wallet-hold.md)

## Context
POS integrations operate over unreliable branch networks where retries, duplicate taps, concurrent cashier requests, voucher brute-forcing, and large catalog pushes (up to 30s timeout in synchronous POS integrations) are everyday occurrences. Every mechanism must strictly match Nugttah POS Integration Guide v2.1.

## Decision
- **Order Ingestion Idempotency (`order-create`):**
  - Enforce uniqueness via a MongoDB unique compound index `{ merchantId: 1, externalOrderId: 1 }` on `orders`.
  - Duplicate key errors (`E11000`) are caught and mapped to **`409 Conflict`** with the bilingual envelope, leaving the wallet and ledger untouched.
- **Single-Use Voucher Consumption (`reward-check` / `reward-redeem`):**
  - Consume vouchers via a single atomic MongoDB `findOneAndUpdate` filter (`{ merchantId, code, status: "active", expiresAt: { $gt: now } }`, setting `status: "redeemed"`, `redeemedAt: now`).
  - The winning concurrent request returns **`200`**; any concurrent loser, already-redeemed, expired, wrong-merchant, or non-existent voucher returns an intentionally **vague `404`** to prevent voucher state enumeration.
  - Enforce per-voucher sliding-window rate limits: **`5 requests / 5 seconds`** for `reward-check` and **`1 request / 5 seconds`** for `reward-redeem`, returning **`429 Too Many Requests`** when exceeded.
- **Wallet Redemption Idempotency:**
  - Require an `Idempotency-Key` header on wallet hold/redemption requests, backed by a unique compound index `{ merchantId: 1, idempotencyKey: 1 }` on `wallet_holds`. Retries return the original recorded result without re-deducting.
- **Upsert-Only Menu Sync (`menu-push`):**
  - Execute branch catalog sync using MongoDB `bulkWrite` (`ordered: false`) with upsert operations keyed by `{ merchantId, branchId, externalItemId }`.
  - **Never auto-deactivate omitted items:** items not present in the payload remain untouched. Only items explicitly sent with `isDeleted: true` are soft-deleted (`isDeleted: true`, `deletedAt: now`).

## Alternatives Considered
1. **Application-Level Check-Then-Insert for `order-create` & `reward-redeem`:** Rejected because check-then-act suffers from TOCTOU race conditions under concurrent requests.
2. **Sequential Mongoose `.save()` Loop for `menu-push`:** Rejected because N sequential round-trips cause 30s+ timeouts on large menus and exhaust the connection pool.
3. **Auto-Deactivating Omitted Menu Items:** Rejected because it conflicts with Nugttah POS Integration Guide v2.1, where partial or incremental pushes rely on explicit `isDeleted`.

## Consequences
- **Positive:** Database-enforced atomic safety for orders and vouchers, exact compliance with POS Guide v2.1 status codes (`200`, `404`, `409`, `429`), and millisecond-level performance on large `menu-push` batches.
- **Negative / Trade-offs:** Per-voucher rate limiting needs a lightweight store (in-memory sliding window or MongoDB TTL-backed counter in MVP without Redis) and careful clock handling.

## Open Questions
None.
