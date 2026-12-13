# T002 Code Review

- **Task:** `T002` — Domain-Facing Platform Kernel (Money, Tenant Auth, Phone, Rate Limiting, Outbox & Seed)
- **Branch:** `feat/T002-platform-kernel`
- **Specification:** [`docs/engineering/tasks/T002/task.md`](./task.md)
- **Implementation Summary:** [`docs/engineering/tasks/T002/implementation.md`](./implementation.md)
- **Review Rubric:** [`docs/engineering/architecture.md`](../../architecture.md), [`docs/engineering/database.md`](../../database.md), TypeScript/Vitest standards, and Nugttah's bilingual envelope (`A002`)

---

## Findings & Resolutions

### Blocking

None.

All acceptance criteria (`AC1`–`AC9`), architectural boundaries, ESR/partial/TTL index definitions, minor-unit integer arithmetic rules, separated auth boundaries, secret redaction, and bilingual response envelopes are satisfied.

---

### Minor

#### `M1` — Missing `workerId` Lock Fencing in Outbox Completion & Failure Updates
- **File:** `src/platform/outbox/outbox.repository.ts:73-116` (and caller `src/platform/outbox/outbox.runner.ts:147-177`)
- **Rule / Reference:** `docs/engineering/architecture.md` §5 (Outbox Consumer — Atomic Claim & Stale-Lock Recovery); `docs/engineering/tasks/T002/task.md` AC7
- **Impact:** `markCompleted` and `markFailedOrDeadLetter` filtered only by `{ _id: jobId, status: "processing" }` without checking `workerId`, allowing a stale worker whose lock was reclaimed to overwrite the reclaiming worker's active job state.
- **Resolution:** **Resolved** — Added mandatory `workerId: string` parameter and `{ _id: jobId, status: "processing", workerId }` lock-fencing filter to `markCompleted` and `markFailedOrDeadLetter` (returning `boolean` and `"pending" | "dead_letter" | "lock_lost"` respectively), updated `OutboxRunner` to pass `this.workerId` and log lock-lost cases, and added an integration test verifying stale-worker fencing in `tests/integration/outbox.integration.test.ts`.

#### `M2` — 22 Untouched `T001` Files Showed Line-Ending-Only Diffs in Working Tree
- **File:** Working tree (22 untouched `T001` tracked files flagged by `core.autocrlf=true` vs Prettier's `lf`)
- **Rule / Reference:** PR hygiene / clean branch diff scoping
- **Impact:** Committing line-ending-only diffs across 22 untouched `T001` files would pollute the `T002` PR diff and git blame history.
- **Resolution:** **Resolved** — Added `.gitattributes` (`* text=auto eol=lf`) aligned with `.prettierrc` and restored all 22 untouched `T001` files so `git status` contains strictly `T002` changes.

#### `M3` — Missing Direct Test Coverage for `createMerchantRateLimiter`, `limiter.reset()`, and `tenantRepository.findActiveBranchByExternalId`
- **File:** `src/platform/http/rate-limit.middleware.ts:85-87,150-164`; `src/platform/tenant/tenant.repository.ts:43-55`; `tests/unit/platform/rate-limit.middleware.test.ts`; `tests/integration/auth.integration.test.ts`
- **Rule / Reference:** `docs/engineering/database.md` §4.2 (mandatory `explain()` verification on critical queries); `docs/engineering/tasks/T002/task.md` §3
- **Impact:** Secondary exported helpers lacked direct unit/integration test assertions.
- **Resolution:** **Resolved** — Added unit tests for `createMerchantRateLimiter` and `limiter.reset()` in `tests/unit/platform/rate-limit.middleware.test.ts`, and added an integration test in `tests/integration/auth.integration.test.ts` verifying `tenantRepository.findActiveBranchByExternalId` cross-tenant isolation, inactive branch rejection, and `IXSCAN` on `branches` `{ merchantId: 1, externalBranchId: 1 }`.

---

### Nit

#### `N1` — `OutboxRunner.processNextJob` Mixed Injected `now` With `Date.now()` / `new Date()`
- **File:** `src/platform/outbox/outbox.runner.ts:121,152,160,170`
- **Rule / Reference:** Testability & deterministic clock handling
- **Impact:** `completedAt` and retry `nextRunAt` used wall-clock time instead of the injected `now` timestamp.
- **Resolution:** **Resolved** — Updated `processNextJob` to use `now` consistently for `completedAt` and `new Date(now.getTime() + backoffMs)` for retry `nextRunAt`.

#### `N2` — Duplicated `bilingualNameSchema` Sub-Schema
- **File:** `src/platform/tenant/merchant.model.ts:22-28` and `src/platform/tenant/branch.model.ts:13-19`
- **Rule / Reference:** DRY / maintainability
- **Impact:** Identical `bilingualNameSchema` definitions existed in both tenant models.
- **Resolution:** **Resolved** — Exported `bilingualNameSchema` from `src/platform/tenant/merchant.model.ts` and reused it in `src/platform/tenant/branch.model.ts`.

---

## Final Re-Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Formatting | `npm run format:check` | Passed (0 issues) |
| Linting & Boundaries | `npm run lint` | Passed (0 errors, 0 warnings) |
| TypeScript Strict Check | `npm run typecheck` | Passed (0 errors) |
| Production Build | `npm run build` | Passed (`dist/` emitted cleanly) |
| Unit & Integration Tests | `npm test` | **Passed (13/13 files, 46/46 tests, 0 failed, 0 skipped)** |

## Sign-Off

Zero unresolved `Blocking`, `Minor`, or `Nit` findings remain. `T002` is ready for **`finalize-task`**.
