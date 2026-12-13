# P002: POS Menu Synchronization (`menu-push`)

- **Status:** Approved
- **Domain:** Merchant Catalog & POS Integration

## Problem Statement
Merchants manage their products, categories, prices, and availability directly inside their POS system. If Nugttah's catalog falls out of sync with the POS—or if large menu pushes time out during peak hours—customers see wrong prices or unavailable items, and branch operations break.

## Business Rules
1. **POS as Source of Truth:** The merchant's POS is the authoritative source for menu categories, items, bilingual item names, prices, and active/availability status.
2. **Branch-Scoped Menus:** Menu synchronization operates **per branch** within a merchant's boundary, allowing each branch to maintain its own item availability and pricing.
3. **Upsert-Only Sync:** When a merchant pushes menu data for a branch, new items are created and existing items (matched by the POS external item identifier within that merchant and branch) are updated with the latest names, prices, categories, and availability.
4. **Explicit Soft-Deletion Only (Never Auto-Deactivate Omitted Items):** Items omitted from a menu push are **left untouched**—the system must never automatically deactivate or delete items simply because they were absent from a push (aligned with Nugttah POS Integration Guide v2.1). An item is soft-deleted/deactivated **only** when the POS explicitly marks it as deleted (`isDeleted`), preserving historical order and Wiser analytics integrity.
5. **Price Integrity:** Every item price is accepted as a non-negative decimal currency amount at the POS boundary and stored internally as an exact minor-unit amount in the merchant's currency.
6. **Large Menu Resilience:** A merchant may push hundreds or thousands of menu items in a single synchronization without blocking live order creation or reward redemptions for that merchant or other merchants.
7. **Sync Auditability:** Each menu synchronization records when it completed, how many items were created, updated, or explicitly soft-deleted, and whether any items were rejected due to invalid data.

## Acceptance Criteria
- **AC1:** Pushing a valid branch menu creates all new items and updates existing items matched by their POS external item identifier for that branch.
- **AC2:** Any previously synced active item for that branch that is omitted from a subsequent menu push remains **active and unchanged**.
- **AC3:** Any item explicitly marked as deleted (`isDeleted`) in a menu push is soft-deleted/unavailable for live ordering while remaining intact for historical orders and analytics.
- **AC4:** Pushing the same branch menu twice produces the exact same catalog state with no duplicate items.
- **AC5:** Updating Branch 1's menu does not alter Branch 2's menu within the same merchant, and Merchant A's menu push never affects Merchant B.
- **AC6:** Invalid item entries (such as negative prices or missing external item identifiers) are rejected with clear bilingual validation errors before corrupting the active catalog.
- **AC7:** A large menu push completes reliably within acceptable operational limits without causing live POS order or redemption flows to fail.

## Open Questions
None — all open questions resolved (`P002-Q1`: aligned with POS Guide v2.1 — upsert-only with explicit `isDeleted`, never auto-deactivate omitted items; `P002-Q2`: branch-scoped menus).
