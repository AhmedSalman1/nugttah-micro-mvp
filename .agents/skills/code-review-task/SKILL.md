---
name: code-review-task
description: Perform a strict line-by-line code review of a feature branch against architecture.md, database.md, TypeScript/test standards, and Nugttah's bilingual envelope, recording findings in docs/engineering/tasks/T00X/review.md.
---

# Code Review Task (`code-review-task`)

Audit the feature branch diff line by line for task `T00X`, classify findings into `Blocking`, `Minor`, and `Nit`, write them to `docs/engineering/tasks/T00X/review.md`, and apply user-approved fixes with full re-verification.

## Step-by-Step Procedure

1. **Load Task Context & Engineering Standards:**
   - Read `docs/engineering/tasks/T00X/task.md` and `docs/engineering/tasks/T00X/implementation.md`.
   - Keep `docs/engineering/architecture.md` and `docs/engineering/database.md` open as the review rubric.

2. **Inspect the Complete Branch Diff Line by Line:**
   - Inspect all changes relative to `main` (`git diff main...HEAD`) as well as any unstaged or untracked files in the working tree.
   - Read every changed or newly added file carefully—do not skim or rely solely on summaries.

3. **Review Against Every Mandatory Dimension:**
   - **Strict TypeScript & Test Hygiene:**
     - `strict: true` compliance, no unsafe `any`, no `@ts-ignore` / `@ts-expect-error` hiding real bugs, DTO types inferred from Zod 4 (`z.infer`).
     - Meaningful unit/integration tests covering happy paths, concurrency/idempotency, tenant isolation, and edge cases.
     - **Zero skipped tests** (`test.skip`, `it.skip`, `describe.skip`, `.todo`, `xit`, `xdescribe`).
   - **Architecture Compliance (`docs/engineering/architecture.md`):**
     - No layer skipping: `Routes` → `Middlewares (Request ID/Logger, Rate Limit, Auth, Zod Validation)` → `Controllers` → `Services` → `Repositories/Models` → `Global Error Handler`.
     - No deep cross-module imports: cross-module calls go **strictly** through each module's public `index.ts` facade; zero circular dependencies.
     - No abstraction leakage (domain services never import `express`; controllers never import Mongoose models or repositories directly).
     - Strict file naming conventions (`*.routes.ts`, `*.schema.ts`, `*.controller.ts`, `*.service.ts`, `*.repository.ts`, `*.model.ts`).
     - Clean separation of Auth Middlewares (`x-pos-token` vs Partner Auth); downstream services never trust client-supplied `merchantId` from `req.body`; secrets redacted in Pino logs.
   - **Database & Financial Safety (`docs/engineering/database.md`):**
     - Mandatory `merchantId` filter on every tenant-scoped read, write, and aggregation `$match`.
     - Compound indexes follow the **ESR rule (Equality → Sort → Range)** and lead with `merchantId`.
     - `autoIndex: false` in production; zero TTL indexes on financial collections (`orders`, `wallets`, `ledger_entries`, `vouchers`, `wallet_holds`, `reconciliation_*`).
     - Integer minor units (`*Minor`) everywhere internally with **zero floating-point money arithmetic**; decimal conversion strictly at the POS HTTP boundary.
     - Multi-document transactions use `snapshot` readConcern, `majority` writeConcern, explicit `ClientSession` propagation, and `TransientTransactionError` retry handling.
   - **Nugttah Bilingual Response Envelope (`A002`):**
     - Every success and error response conforms to `{ statusCode, message: { en, ar }, data }`.
     - Exact POS Guide v2.1 status codes (`200`, `400`, `401`, `404` vague anti-enumeration for vouchers, `409` duplicate conflict, `429` rate limit).

4. **Classify Findings & Write `docs/engineering/tasks/T00X/review.md`:**
   - Group every finding under:
     - **`Blocking`** — Must be fixed before PR/merge (tenant isolation leak, financial/precision bug, missing transaction/retry, architecture/layer violation, deep cross-module import, skipped test, unmet acceptance criterion).
     - **`Minor`** — Important quality/maintainability improvement or non-critical edge case.
     - **`Nit`** — Minor naming, formatting, or readability polish.
   - For each finding, include: unique ID (`B1`, `M1`, `N1`, ...), exact file path and line number(s), violated rule/doc reference, concrete impact, and recommended fix.
   - If no issues are found in a severity category, state `None.` explicitly.

5. **Present Findings & Wait for User Decisions:**
   - Present the categorized findings concisely to the user and ask which fixes they want applied (all `Blocking` findings must be addressed before finalizing).
   - **Wait** for the user's decision before editing code.

6. **Apply Approved Fixes, Re-Verify & Update `review.md`:**
   - Implement every user-approved fix cleanly.
   - Re-run linter, `tsc --noEmit`, and all unit/integration tests (confirming 0 failures and 0 skipped tests).
   - Update `docs/engineering/tasks/T00X/review.md` with the resolution status (`Resolved` / `Deferred` / `Accepted as-is`) for every finding and the final re-verification command results.

## What Done Looks Like

- Full branch diff reviewed line by line against TypeScript/tests, `architecture.md`, `database.md`, and Nugttah's bilingual envelope.
- `docs/engineering/tasks/T00X/review.md` exists with all findings classified into `Blocking`, `Minor`, and `Nit`.
- User has reviewed the findings and decided which fixes to apply.
- All approved fixes (including **100% of `Blocking` findings**) are applied, linter + `tsc --noEmit` + all tests pass with 0 skipped tests, and `review.md` is updated with final resolutions.

## What Not Done Looks Like

- Reviewing only a summary instead of inspecting the branch diff line by line.
- Applying discretionary fixes without presenting findings to the user first.
- Leaving any `Blocking` finding unresolved or undocumented in `review.md`.
- Skipping re-verification (lint, `tsc --noEmit`, tests) after applying review fixes.

## Suggested Next Step

Once `docs/engineering/tasks/T00X/review.md` has zero unresolved `Blocking` findings, run **`finalize-task`** for `T00X` to open the PR, verify CI, and merge after approval.
