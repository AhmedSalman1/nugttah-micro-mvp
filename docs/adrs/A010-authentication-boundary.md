# A010: Authentication Boundary (`x-pos-token` vs Partner Analytics Auth)

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md), [P005](../prds/P005-wiser-merchant-analytics.md), [P006](../prds/P006-daily-pos-reconciliation.md)

## Context
The Micro-MVP serves two distinct caller surfaces: (1) automated Merchant POS systems calling inbound webhooks (`menu-push`, `order-create`, `reward-check`, `reward-redeem`, wallet holds), and (2) Partner Portal / internal operators querying `Wiser` analytics and reviewing daily reconciliation discrepancies. Full customer registration, login UI, and RBAC management are explicitly out of scope for the MVP.

## Decision
- **POS Webhook Authentication (`x-pos-token`):**
  - All POS endpoints require the `x-pos-token` header.
  - Merchant POS tokens are stored **hashed** (e.g., SHA-256 with constant-time comparison) rather than plaintext, and support **zero-downtime rotation** (storing active + previous grace-window token hashes per merchant).
  - On missing, invalid, or revoked tokens, return **`401 Unauthorized`** with exact Nugttah POS Guide v2.1 bilingual error messages in the standard `{ statusCode, message: { en, ar }, data }` envelope.
  - Upon verification, inject the resolved `merchantId`, `currency`, and merchant config into `req.merchant` so downstream services never accept a client-supplied `merchantId` from the request body.
- **Lightweight Partner Auth Middleware (`Wiser` & Reconciliation):**
  - Partner endpoints use a separate lightweight Partner API key / signed bearer middleware (distinct from `x-pos-token`) scoped to a merchant (or operator role for reconciliation approval), keeping POS credentials isolated from Partner Portal access without building full login/RBAC UI in MVP.

## Alternatives Considered
1. **Reusing `x-pos-token` for Partner Analytics:** Rejected because POS terminals should not automatically have access to financial analytics or reconciliation approval endpoints, and token rotation policies differ.
2. **Full JWT + OAuth2 + RBAC Management System:** Rejected as explicitly out of scope for the Micro-MVP.
3. **Plaintext Token Storage in MongoDB:** Rejected because a read-only database leak would immediately compromise every merchant's POS integration.

## Consequences
- **Positive:** Strong tenant isolation, safe token storage with rotation support, clean separation between POS and Partner surfaces, and exact POS Guide v2.1 `401` compliance.
- **Negative / Trade-offs:** Seed/fixture scripts must output plaintext tokens once during local setup while persisting only their hashes in MongoDB.

## Open Questions
None.
