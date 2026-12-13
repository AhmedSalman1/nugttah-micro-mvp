# Nugttah Micro-MVP — Product Requirements Documents (PRDs)

This folder contains the business requirements for the **Nugttah Micro-MVP**. Each PRD documents **one independent business decision** (business rules, acceptance criteria, and open questions) with **no technical implementation details**.

## Scope

### In Scope
- Multi-tenant merchant isolation, bilingual messaging, and GCC currency precision (`P001`)
- POS menu synchronization (`menu-push`) (`P002`)
- POS order recording and loyalty/cashback earning (`order-create`) (`P003`)
- Reward eligibility check, partial wallet payment, and hold lifecycle (`reward-check` / `reward-redeem`) (`P004`)
- Wiser merchant analytics and menu engineering insights (`P005`)
- Daily POS reconciliation and discrepancy handling (`P006`)

### Out of Scope (Current MVP)
- Full customer registration, login, and role-based access control (RBAC) management UI
- Customer mobile application and Partner Portal UI (external POS and Partner Portal interactions are simulated)
- Live integrations with real Foodics POS or external payment gateways

## PRD Index

| ID | Title | Status |
| :--- | :--- | :--- |
| [P001](./P001-merchant-isolation-and-currency.md) | Merchant Isolation, Bilingual Messaging & Currency Precision | Approved |
| [P002](./P002-menu-sync.md) | POS Menu Synchronization (`menu-push`) | Approved |
| [P003](./P003-order-sync-and-loyalty-earn.md) | POS Order Recording & Loyalty Earning (`order-create`) | Approved |
| [P004](./P004-reward-redemption-and-wallet-hold.md) | Reward Voucher Redemption & Wallet Hold Lifecycle | Approved |
| [P005](./P005-wiser-merchant-analytics.md) | Wiser Merchant Analytics & Menu Engineering | Approved |
| [P006](./P006-daily-pos-reconciliation.md) | Daily POS Reconciliation & Discrepancy Resolution | Approved |
