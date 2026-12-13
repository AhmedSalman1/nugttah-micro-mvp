# P001: Merchant Isolation, Bilingual Messaging & Currency Precision

- **Status:** Approved
- **Domain:** Platform Foundation & Multi-Tenancy

## Problem Statement
Nugttah serves multiple independent restaurants and cafes across GCC markets. Without strict isolation between merchants, accurate currency handling, and bilingual communication, one merchant's actions could leak into another merchant's data, small currency rounding errors could compound into major financial discrepancies, and Arabic/English users could receive unclear feedback.

## Business Rules
1. **Strict Tenant Isolation:** Every merchant operates in a completely isolated business boundary. A merchant's POS integration must authenticate with a merchant-specific credential and may only access or modify that merchant's own branches, menus, orders, customer balances, and analytics.
2. **Per-Merchant Closed-Loop Wallets:** Each customer's wallet/cashback balance is strictly scoped per merchant (closed-loop per brand). A balance earned at Merchant A can only be checked, held, or redeemed at Merchant A.
3. **Customer Identity:** Customers are identified by a normalized international phone number (GCC and international formats).
4. **Multi-Currency GCC Precision & POS Decimal Boundary:** The platform supports GCC currencies from day one—**SAR** (2 decimal places, 100 halalas = 1 SAR), **KWD** (3 decimal places, 1000 fils = 1 KWD), and **AED** (2 decimal places, 100 fils = 1 AED). Every merchant has a configured currency. To comply with Nugttah's POS Integration Guide v2.1, monetary amounts are accepted and returned as **decimal currency values** (e.g., decimal SAR) at the external POS boundary, then converted immediately into **exact integer minor units** for all internal storage, calculations, and ledger accounting with zero floating-point rounding loss.
5. **Canonical Timestamps:** All business event timestamps (orders, ledger movements, holds, and reports) are recorded in a single canonical time standard (UTC) so cross-branch and cross-timezone reporting remains consistent.
6. **Bilingual Responses & Standardized Outcomes:** Every user-facing or partner-facing status and error message must be provided in both English and Arabic, using consistent business outcomes (success, validation error, unauthorized credential, not found, duplicate conflict, and rate limit exceeded).
7. **Abuse Protection:** High-frequency or abusive traffic from any single merchant integration or voucher lookup must be throttled without degrading service for other merchants.

## Acceptance Criteria
- **AC1:** A request authenticated for Merchant A cannot read, create, update, or affect any menu, order, wallet balance, or analytics belonging to Merchant B.
- **AC2:** A customer's balance earned at Merchant A is not visible or spendable at Merchant B.
- **AC3:** A request with a missing, invalid, or revoked merchant credential is rejected with a clear bilingual error message.
- **AC4:** Repeated monetary additions and deductions in SAR (2 decimals), KWD (3 decimals), and AED (2 decimals) produce exact totals with zero rounding drift.
- **AC5:** Every recorded order, ledger entry, and report carries a canonical UTC timestamp.
- **AC6:** Every success and error response includes both English and Arabic messages.

## Open Questions
None — all open questions resolved (`P001-Q1`: per-merchant closed-loop wallets; `P001-Q2`: multi-currency GCC — SAR, KWD, AED).
