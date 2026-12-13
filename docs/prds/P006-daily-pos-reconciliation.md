# P006: Daily POS Reconciliation & Discrepancy Resolution

- **Status:** Approved
- **Domain:** Financial Integrity & Operations

## Problem Statement
In real-world restaurant operations, a cashier may void or refund an order on the POS while the branch internet is down, or a POS notification may fail to reach Nugttah. Over time, these silent mismatches cause drift between the POS sales record and Nugttah's orders and loyalty ledger, leading to inaccurate merchant settlements and unrevoked rewards.

## Business Rules
1. **Daily End-of-Day Comparison:** Once per day per merchant, the system compares the merchant's external POS daily order summary (closed, voided, and refunded orders for the last 24 hours) against Nugttah's recorded orders and ledger entries.
2. **Two-Step Audit:**
   - **Fast Summary Check:** First compare aggregate totals (order count, gross sales, voided/refunded totals). If totals match exactly, mark the merchant's daily reconciliation as `matched` and stop.
   - **Order-Level Drilldown:** Only when a discrepancy is detected, compare individual orders by external POS order reference to pinpoint the exact missing, mismatched, or voided orders.
3. **Flag for Review Before Adjustment:** Detected discrepancies are recorded in a permanent reconciliation report with status `pending_review` (including merchant, date, external order reference, expected POS state, Nugttah recorded state, and monetary/cashback variance). Customer balances are **not** automatically debited during detection so unexpected negative balances are prevented.
4. **Approved Immutable Corrections Only:** Once an operator approves a flagged discrepancy for resolution, the financial correction is recorded as a new **adjustment ledger entry** referencing the reconciliation report—never by deleting or mutating historical ledger entries—and the discrepancy is marked `resolved`.
5. **Simulated POS Feed for MVP:** For this MVP, the external POS daily summary is provided through a simulated POS reconciliation feed/input so the full audit and review-resolution workflow can be verified end-to-end.

## Acceptance Criteria
- **AC1:** When POS daily totals match Nugttah's recorded orders for a merchant, the reconciliation run completes as `matched` with zero discrepancies recorded.
- **AC2:** When an order was voided or refunded on the POS without notifying Nugttah (or is missing/mismatched in amount), the reconciliation run identifies the exact external order reference, records the variance as `pending_review`, and leaves the customer's wallet balance untouched until approved.
- **AC3:** Approving a flagged discrepancy appends an immutable adjustment entry to the ledger without altering or deleting any original ledger entries, and transitions the discrepancy to `resolved`.
- **AC4:** Re-running reconciliation for the same merchant and date does not create duplicate discrepancy records or duplicate adjustments.

## Open Questions
None — all open questions resolved (`P006-Q1`: flag discrepancies for review first, then resolve via approved immutable adjustment ledger entry).
