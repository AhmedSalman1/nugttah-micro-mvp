# T004 Code Review

- **Task:** `T004` — Wallet, Double-Entry Ledger, Reward Vouchers & Hold Lifecycle (`wallet-ledger`)
- **Branch:** `feat/T004-wallet-ledger`
- **Specification:** [`docs/engineering/tasks/T004/task.md`](./task.md)
- **Implementation Summary:** [`docs/engineering/tasks/T004/implementation.md`](./implementation.md)
- **Review Rubric:** [`docs/engineering/architecture.md`](../../architecture.md), [`docs/engineering/database.md`](../../database.md), TypeScript/Vitest standards, and Nugttah's bilingual envelope (`A002`)

---

## Findings & Resolutions

### Blocking

None.

All acceptance criteria (`AC1`–`AC7`), Modular Monolith boundaries (zero cross-module imports, public `index.ts` facade, framework-agnostic services with zero `express` imports, controller free of model/repository imports), tenant isolation (`req.merchant.merchantId` enforced on every read and write), exact integer minor-unit math (`SAR`/`KWD`/`AED` with decimal conversion strictly at the HTTP boundary), multi-document ACID transactions (`snapshot` / `majority` via `withTransactionRetry`), `autoIndex: false` in production, zero TTL indexes on financial collections, Nugttah's bilingual response envelope (`A002`), and strict TypeScript/test hygiene (0 `any`, 0 `@ts-ignore`/`@ts-expect-error`, 0 skipped tests) are satisfied.

---

### Minor

#### `M1` — In-Memory `SORT` Stage in `getLatestMerchantLiabilityBalance` & Incomplete `explain()` Verification
- **File:** `src/modules/wallet-ledger/ledger.repository.ts:102-105` and `tests/integration/wallet-ledger.integration.test.ts:846-921`
- **Rule / Reference:** `docs/engineering/database.md` §4.1 (ESR index `{ merchantId: 1, accountType: 1, createdAt: -1 }`) & §4.2 #3 (mandatory `.explain("executionStats")` asserting `IXSCAN`, zero unintended `COLLSCAN`, and bounded `totalDocsExamined`).
- **Impact:** `getLatestMerchantLiabilityBalance` sorted by `{ createdAt: -1, _id: -1 }`, which could not be satisfied purely by `{ merchantId: 1, accountType: 1, createdAt: -1 }`, causing a blocking in-memory `SORT` over all `merchant_liability` entries on every financial write. Additionally, the `explain()` test omitted `totalDocsExamined` assertions, zero-`SORT` assertions, and `{ merchantId: 1, referenceId: 1, type: 1 }` coverage.
- **Resolution:** **Resolved** — Updated `ledger.repository.ts:105` to `.sort({ createdAt: -1 })` for index-ordered `IXSCAN` + `LIMIT(1)` (`totalDocsExamined === 1`, zero `SORT` stage). Updated `wallet-ledger.integration.test.ts` to assert zero blocking `SORT` stages, exact bounded `executionStats.totalDocsExamined` on all explain queries, and added an explain check for `{ merchantId, referenceId, type }`.

#### `M2` — Append-Only Ledger Guard Does Not Block `findOneAndReplace` or Document `.save()` Updates
- **File:** `src/modules/wallet-ledger/ledger-entry.model.ts:77-91`
- **Rule / Reference:** `docs/engineering/database.md` §2 & §3 ("`ledger_entries` is strictly insert-only; updates/deletes forbidden per A006 and A009").
- **Impact:** `BLOCKED_MUTATION_HOOKS` omitted `findOneAndReplace` and a `pre("save")` guard for `!this.isNew`.
- **Resolution:** **Resolved** — Added `"findOneAndReplace"` to `BLOCKED_MUTATION_HOOKS`, added a `pre("save")` hook rejecting `!this.isNew`, and verified both in `tests/integration/wallet-ledger.integration.test.ts`.

#### `M3` — `merchant_liability.balanceAfterMinor` Can Drift Under Concurrent Multi-Customer Transactions
- **File:** `src/modules/wallet-ledger/ledger.service.ts:69-73`
- **Rule / Reference:** `docs/engineering/database.md` §2 & §5.1 (Snapshot Isolation concurrency behavior).
- **Impact:** Under MongoDB `snapshot` isolation, concurrent transactions for different customers of the same merchant read the same latest `merchant_liability` entry without a write conflict (zero-sum double-entry `amountMinor` remains exact, while `balanceAfterMinor` on the merchant leg can skew).
- **Resolution:** **Resolved** — Documented explicitly in `ledger.service.ts` that `merchant_liability.balanceAfterMinor` is a best-effort point-in-time snapshot (avoiding hot-document write contention on `merchants`), with authoritative merchant liability always derived by summing `amountMinor`.

#### `M4` — Missing Cross-Merchant Tenant-Isolation Integration Test on Hold `confirm` and `release`
- **File:** `tests/integration/wallet-ledger.integration.test.ts:561-783`
- **Rule / Reference:** `docs/engineering/database.md` §4 & `docs/engineering/tasks/T004/task.md` §4 (tenant isolation test coverage).
- **Impact:** Integration suite did not explicitly verify that Merchant B receives `404` when calling `confirm` or `release` with Merchant A's `holdId`.
- **Resolution:** **Resolved** — Added cross-merchant `404` assertions for both `confirm` and `release` in `tests/integration/wallet-ledger.integration.test.ts`.

---

### Nit

#### `N1` — Redundant `.slice(0, 0)` Expression in Unit Test
- **File:** `tests/unit/wallet-ledger/reward.schema.test.ts:46`
- **Rule / Reference:** Test readability and hygiene.
- **Impact:** Leftover typo `"+965551234567".slice(0, 0) + "+96555123456"`.
- **Resolution:** **Resolved** — Simplified to `"+96555123456"`.

#### `N2` — `sweepExpiredHolds` Double-Counts `releasedCount` Under Concurrent Sweeper Instances
- **File:** `src/modules/wallet-ledger/wallet.service.ts:556-561`
- **Rule / Reference:** `docs/engineering/architecture.md` §5 (Worker observability & idempotency).
- **Impact:** A second concurrent sweeper hitting an already-released expired hold incremented `releasedCount` instead of `skippedCount` (DB state remained safe).
- **Resolution:** **Resolved** — Extracted `releaseHoldWithTransitionStatus` in `wallet.service.ts` so `sweepExpiredHolds` increments `releasedCount` only when a hold actually transitioned from `held` to `released`.

#### `N3` — Dev Seed Script Imports `VoucherModel` Directly From Module Internals
- **File:** `scripts/seed.ts:2`
- **Rule / Reference:** `docs/engineering/architecture.md` §3.3 (module encapsulation).
- **Impact:** Local dev-only seed script outside `src/modules/` imports `VoucherModel` directly.
- **Resolution:** **Accepted as-is** per user decision.

---

## Final Re-Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Formatting | `npm run format:check` | Passed (0 issues) |
| Linting & Boundaries | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Check | `npm run typecheck` | Passed (`tsc --noEmit`, 0 errors) |
| Production Build | `npm run build` | Passed (`dist/` emitted cleanly) |
| Full Test Suite | `npm test` | **Passed (20/20 files, 87/87 tests, 0 failed, 0 skipped)** |

## Sign-Off

Zero unresolved `Blocking`, `Minor`, or `Nit` findings remain (`M1`–`M4`, `N1`, `N2` resolved; `N3` accepted as-is). Ready to run **`finalize-task`** for `T004`.
