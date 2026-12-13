# A006: Money Precision, Append-Only Double-Entry Ledger & Wallet Hold State Machine

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P004](../prds/P004-reward-redemption-and-wallet-hold.md)

## Context
Financial bugs in loyalty wallets cause direct monetary loss, audit failures, and customer disputes. At the same time, Nugttah's POS Integration Guide v2.1 exchanges decimal currency values (e.g., decimal SAR) at the external POS API boundary, while internal calculations across SAR (2 decimals), KWD (3 decimals), and AED (2 decimals) must remain 100% immune to IEEE-754 floating-point drift, concurrent double-spending, and MongoDB write-conflict errors.

## Decision
- **Decimal Boundary ↔ Integer Minor Units Internally:**
  - Accept and return decimal currency values at the external POS HTTP boundary (per POS Guide v2.1), validating decimal precision against the merchant's currency exponent (`SAR: 2`, `KWD: 3`, `AED: 2`).
  - Convert immediately at the boundary to **exact integer minor units** (`amountMinor`: halalas `÷100`, fils `÷1000` for KWD, fils `÷100` for AED) using string/scale-safe parsing—never floating-point arithmetic inside domain logic or MongoDB storage.
- **Append-Only Double-Entry Ledger:**
  - Every financial movement (cashback earn, wallet redeem, reconciliation adjustment) appends immutable paired entries in `ledger_entries` (customer wallet side + merchant liability side summing to zero) with `createdAt`, `type`, `reason`, `referenceId`, `amountMinor`, and `balanceAfterMinor`.
  - Updates or deletes on `ledger_entries` are strictly forbidden.
  - `wallets` stores cached `currentBalanceMinor` and `heldBalanceMinor` updated atomically inside the same MongoDB transaction as the ledger insert.
- **Wallet Hold State Machine with TTL Expiry:**
  - `availableBalanceMinor = currentBalanceMinor - heldBalanceMinor`.
  - Hold placement executes an atomic conditional update (`currentBalanceMinor - heldBalanceMinor >= requestedMinor`) inside a MongoDB transaction, transitioning the hold to `held` with `expiresAt = now + 15 minutes`.
  - Confirmation transitions `held` → `completed`, decrements both `currentBalanceMinor` and `heldBalanceMinor`, and appends the debit ledger pair.
  - Explicit cancellation or the background hold sweeper (after `expiresAt`) transitions `held` → `released` and decrements `heldBalanceMinor` without writing a debit entry.
- **Transaction Retry on `TransientTransactionError`:**
  - All financial MongoDB transactions run through a shared retry helper that automatically retries on MongoDB `TransientTransactionError` / `WriteConflict` with bounded jittered backoff.

## Alternatives Considered
1. **MongoDB `Decimal128` Everywhere:** Avoids IEEE-754 float drift, but complicates TypeScript arithmetic (requires big-decimal wrapper libraries on every operation) compared to native safe integers in minor units.
2. **Single Mutable `balance` Field Without Ledger:** Rejected because it destroys auditability and violates financial accounting invariants.
3. **Optimistic Refund on POS Network Timeout:** Rejected because guessing on unknown POS outcomes causes double-credit/double-spend losses.

## Consequences
- **Positive:** Zero floating-point drift across GCC currencies, full audit trail, provable concurrency safety under simultaneous redemptions, and resilience to MongoDB write conflicts.
- **Negative / Trade-offs:** Slightly more complex transaction code and a background sweeper job required to release expired holds.

## Open Questions
None.
