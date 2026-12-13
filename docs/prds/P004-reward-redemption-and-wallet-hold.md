# P004: Reward Voucher Redemption & Wallet Hold Lifecycle (`reward-check` / `reward-redeem` & Wallet Payment)

- **Status:** Approved
- **Domain:** Rewards, Wallet & Financial Consistency

## Problem Statement
Customers redeem rewards at the cashier in two ways: (1) presenting a single-use POS reward voucher (`reward-check` / `reward-redeem`), and (2) spending accumulated wallet cashback to pay for all or part of a bill. In real-world branches, two critical failures happen constantly: concurrent double-spend attempts and mid-transaction network drops. Guessing or leaking voucher state causes direct financial loss or abuse.

## Business Rules

### Part A — Single-Use POS Reward Vouchers (`reward-check` / `reward-redeem`, per POS Guide v2.1)
1. **Voucher Eligibility Check (`reward-check`):** The POS can check whether a customer's voucher code is valid and eligible for the authenticated merchant before redemption.
2. **Atomic Single-Use Voucher Consumption (`reward-redeem`):** A reward voucher may be consumed **at most once**. If two concurrent redemption requests target the same voucher, exactly one succeeds and the losing request is rejected.
3. **Vague Not-Found Rejection (Anti-Enumeration):** Any invalid, expired, already-redeemed, wrong-merchant, or concurrently-lost voucher check/redemption must return an intentionally vague "not found" error without revealing whether the voucher ever existed or was previously redeemed.
4. **Per-Voucher Rate Limiting:** To prevent brute-force guessing and rapid replay abuse on voucher codes:
   - `reward-check` is limited to **5 requests per 5 seconds per voucher**.
   - `reward-redeem` is limited to **1 request per 5 seconds per voucher**.
   - Requests exceeding these limits are rejected as rate-limited.

### Part B — Wallet Cashback Partial Payment & Hold Lifecycle
5. **Wallet Balance Visibility:** Before deducting any wallet balance, the POS can check a customer's `currentBalance`, `heldBalance`, and **available balance** (`Available = Current − Held`) for that merchant (returned in decimal currency units at the POS boundary, calculated in integer minor units internally).
6. **Record First, Confirm Before Payout:** A wallet payment must never be granted at the cashier before Nugttah has recorded and confirmed the hold or deduction in the System of Record.
7. **Hold State Machine & 15-Minute Expiry:** A wallet redemption follows an explicit lifecycle:
   - `held` (funds reserved; `availableBalance` decreases immediately while `currentBalance` stays intact until confirmation)
   - `completed` (POS confirms the bill closed; held amount is permanently deducted and recorded as an immutable debit ledger entry)
   - `released` (POS explicitly cancels the bill, or **15 minutes** elapse without confirmation; held amount is automatically returned to `availableBalance` with no debit entry)
8. **Never Guess on Unknown Outcomes:** If the connection drops while a wallet redemption is in progress, the funds remain `held` until explicitly confirmed, cancelled, or expired after 15 minutes—never optimistically refunded while the POS outcome is unknown.
9. **No Negative Available Balance (Concurrency Safety):** Even if multiple wallet redemption requests arrive simultaneously for the same customer, total active holds and completed debits must never cause the customer's available balance to drop below zero.
10. **Idempotent Wallet Redemptions:** Every wallet redemption request must carry a unique redemption reference (idempotency key). Retrying the same request returns the original outcome without deducting the balance a second time.
11. **Full & Partial Payment Support (Up to 100%):** A customer may pay any amount up to **100%** of the order total using their available wallet balance. The response clearly indicates the redeemed amount and the remaining amount due at the POS.

## Acceptance Criteria
- **AC1 (Voucher Check & Redeem):** Checking a valid merchant-scoped voucher succeeds; redeeming it consumes it atomically so a second or concurrent redemption fails with a vague not-found error.
- **AC2 (Voucher Anti-Enumeration):** Checking or redeeming a non-existent, expired, already-used, or other-merchant voucher returns the same vague not-found error.
- **AC3 (Voucher Rate Limits):** Exceeding 5 `reward-check` calls in 5 seconds or 1 `reward-redeem` call in 5 seconds for the same voucher rejects the excess requests as rate-limited.
- **AC4 (Wallet Check & Hold):** Checking a customer's wallet returns exact `currentBalance`, `heldBalance`, and `availableBalance`; placing a hold immediately reduces `availableBalance` and blocks concurrent requests exceeding remaining `availableBalance`.
- **AC5 (Hold Completion & Release):** Confirming a held redemption (`completed`) permanently deducts `currentBalance`, clears `heldBalance`, and appends an immutable debit ledger entry; cancelling or expiring after 15 minutes (`released`) restores `availableBalance` without changing `currentBalance`.
- **AC6 (Partial & Full Wallet Payment):** A customer with sufficient balance can pay up to 100% of an order total, or a partial amount with the exact remaining due clearly reported.
- **AC7 (Wallet Concurrency & Idempotency):** Two concurrent wallet redemptions for 100% of a customer's balance result in exactly one succeeding and one failing; retrying with the same idempotency key returns the original result without double deduction.

## Open Questions
None — all open questions resolved (`P004-Q1`: 15-minute hold expiration; `P004-Q2`: allow up to 100% of order total; aligned with POS Guide v2.1 single-use voucher semantics and per-voucher rate limits).
