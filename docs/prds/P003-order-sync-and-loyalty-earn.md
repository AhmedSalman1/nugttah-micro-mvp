# P003: POS Order Recording & Loyalty Earning (`order-create`)

- **Status:** Approved
- **Domain:** Orders, Loyalty & Ledger

## Problem Statement
When a customer completes a purchase at a merchant's branch, the POS sends the closed order to Nugttah so the order is recorded and the customer earns loyalty cashback. Because branch networks are unreliable, the POS may retry the same order multiple times; without strict duplicate protection and an auditable ledger, customers could receive double rewards and merchants would lose money.

## Business Rules
1. **Order Recording:** Every valid closed order from an authenticated merchant POS is recorded with its external POS order reference, branch, customer phone number, line items, gross total, wallet redemption/discounts applied, net amount paid, currency, and completion timestamp. Decimal currency amounts from the POS are converted immediately into exact integer minor units internally.
2. **Direct Wallet Cashback Model:** Each merchant configures a cashback percentage (e.g., 5%). Eligible orders award direct wallet cashback in exact minor currency units (rounded down to the nearest whole minor unit so no fractional-unit liability is invented).
3. **Net-Paid Earning Base:** Cashback is calculated strictly on the **net amount paid via external payment methods (cash/card)**—excluding any portion of the order paid via wallet balance or discounts—to prevent infinite cashback loops.
4. **Strict Duplicate Protection (Idempotency):** Within a single merchant, an external POS order reference may only be processed **once**. Any subsequent submission with the same external order reference must be rejected as a duplicate conflict without recording a second order or awarding additional cashback.
5. **Atomic Order & Cashback Recording:** Recording the order and crediting the customer's earned cashback must succeed or fail together. An order must never be recorded without its corresponding cashback credit, and cashback must never be credited without its source order.
6. **Append-Only Financial Ledger:** Every earned cashback credit must be recorded as an immutable ledger entry containing the timestamp, movement type, business reason, source order reference, exact minor-unit amount, and resulting balance. Balances must never be overwritten without a matching ledger entry.
7. **Balanced Accounting Principle:** Every customer cashback credit is paired with the corresponding merchant liability side so that total system accounting remains balanced (net zero across paired accounts).
8. **Anonymous Orders:** If an order does not include a customer phone number, the order is still recorded for merchant analytics (`Wiser`), but no customer wallet cashback is awarded.

## Acceptance Criteria
- **AC1:** Submitting a new valid POS order with a customer phone number records the order, appends a cashback credit entry to the customer's merchant-scoped ledger, and increases the customer's wallet balance by the exact cashback calculated on the net paid amount.
- **AC2:** On a partial wallet payment order (e.g., 100 SAR gross total paid with 30 SAR wallet + 70 SAR cash/card at 10% cashback), the customer earns cashback strictly on the 70 SAR net paid amount (7.00 SAR = 700 halalas), not on 100 SAR.
- **AC3:** Submitting the same external POS order reference a second time for the same merchant is rejected as a duplicate conflict, and the customer's balance and ledger remain unchanged.
- **AC4:** Submitting the same external POS order reference for a *different* merchant succeeds independently (no cross-merchant collision).
- **AC5:** Submitting a valid order without a customer phone number records the order for analytics without creating a customer wallet or ledger entry.
- **AC6:** The customer's current balance always equals the exact sum of their immutable ledger entries, and paired customer/merchant ledger totals sum to zero.

## Open Questions
None — all open questions resolved (`P003-Q1`: direct wallet cashback; `P003-Q2`: calculate cashback on net paid amount only).
