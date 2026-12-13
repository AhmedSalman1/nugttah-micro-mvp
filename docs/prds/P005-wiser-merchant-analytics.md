# P005: Wiser Merchant Analytics & Menu Engineering

- **Status:** Approved
- **Domain:** Merchant Intelligence (`Wiser`)

## Problem Statement
Merchants accumulate thousands of POS orders and loyalty transactions, but raw receipts do not tell them which menu items drive revenue, which items underperform, how often loyalty customers return, or whether their loyalty program is profitable. **Wiser** turns operational order and ledger data into actionable business reports for merchants.

## Business Rules
1. **Merchant-Scoped Reporting:** Every Wiser report is strictly isolated to the authenticated merchant and may be filtered by date range (UTC) and optionally by branch.
2. **Three Core MVP Views:** Wiser provides three distinct business views for the selected period and optional branch:
   - **Business Health Summary:** Total orders, gross sales, average order value (AOV), unique active customers, and repeat customer rate (customers with 2+ orders in the period).
   - **Menu Engineering:** Top-performing and underperforming menu items ranked by units sold and gross revenue.
   - **Loyalty ROI:** Total cashback issued, total cashback redeemed, redemption rate, and loyalty cost as a percentage of gross sales.
3. **Hybrid Freshness & Operational Safety:** Historical completed UTC days are served from daily pre-aggregated summaries so multi-month reports remain fast and never degrade live POS operations during peak hours, while the current in-progress UTC day reflects live activity.
4. **Accurate Monetary Reporting:** All revenue, AOV, and loyalty totals are computed from exact minor-unit figures with zero rounding drift.

## Acceptance Criteria
- **AC1:** A merchant requesting the Business Health Summary for a date range receives accurate totals for gross sales, order count, AOV, unique customers, and repeat customer rate matching the recorded orders for that period.
- **AC2:** A merchant requesting Menu Engineering receives top and bottom items ranked by revenue and quantity sold, matching the recorded order line items.
- **AC3:** A merchant requesting Loyalty ROI receives exact totals for cashback issued, cashback redeemed, redemption rate, and loyalty cost percentage matching the ledger entries for that period.
- **AC4:** Reports spanning historical dates and the current UTC day combine daily pre-aggregated history with current-day figures accurately without degrading live POS traffic.
- **AC5:** Filtering by a specific branch returns metrics strictly for that branch; omitting the branch filter aggregates across all of the merchant's branches.
- **AC6:** Merchant A can never view analytics derived from Merchant B's orders or ledger.

## Open Questions
None — all open questions resolved (`P005-Q1`: include all three views; `P005-Q2`: daily pre-aggregated history + live current UTC day).
