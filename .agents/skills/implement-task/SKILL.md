---
name: implement-task
description: Implement an approved Nugttah Micro-MVP task from docs/engineering/tasks/T00X/task.md on a feature branch, run all checks and live HTTP verification, and write implementation.md.
---

# Implement Task (`implement-task`)

Execute an approved task specification from `docs/engineering/tasks/T00X/task.md` cleanly on a dedicated feature branch, verify all automated checks and live HTTP behavior, and record the summary in `docs/engineering/tasks/T00X/implementation.md`.

## Step-by-Step Procedure

1. **Read `task.md` & Enforce Open-Questions Gate:**
   - Read `docs/engineering/tasks/T00X/task.md` in full.
   - **Hard Gate:** Inspect `## Open Questions`. If ANY unresolved question exists, **STOP immediately**—do not create a branch or write a single line of code. Ask the user in Arabic to resolve the remaining open questions first.

2. **Re-Verify Architecture & Database Constraints:**
   - Consult `docs/engineering/architecture.md`, `docs/engineering/database.md`, and any PRDs/ADRs referenced in `task.md`.
   - Confirm exact module boundaries, file naming conventions, index specs, money minor-unit rules, and transaction requirements.

3. **Ensure a Dedicated Feature Branch (Never `main`):**
   - Check the current git branch (`git branch --show-current`).
   - **Never** write code directly on `main`.
   - If currently on `main`, create and switch to a dedicated feature branch named `feat/T00X-<short-kebab-slug>` (e.g., `feat/T001-platform-bootstrap`).

4. **Implement Strictly to Plan & Approved ADRs:**
   - Follow Modular Monolith & Layered Dependency Rules (`docs/engineering/architecture.md`):
     - Intra-module flow: `*.routes.ts` → `*.schema.ts` → `*.controller.ts` → `*.service.ts` → `*.repository.ts` → `*.model.ts`.
     - Services must never import `express`; controllers must never touch Mongoose models or repositories directly.
     - Cross-module calls go **only** through each module's public `index.ts` facade (zero deep cross-module imports, zero circular dependencies).
   - Follow Database & Financial Safety Rules (`docs/engineering/database.md`):
     - Strict `merchantId` tenant isolation on every tenant-scoped query and compound index.
     - Exact integer minor units (`SAR: 2`, `KWD: 3`, `AED: 2`) internally; decimal conversion strictly at the POS HTTP boundary; zero floating-point money math.
     - `autoIndex: false` in production; explicit `ClientSession` propagation; `snapshot` readConcern / `majority` writeConcern with `TransientTransactionError` retry handling.
   - Follow HTTP & Observability Rules (`A002`, `A009`, `A010`, `A012`):
     - Unified bilingual envelope `{ statusCode, message: { en, ar }, data }`.
     - Strict separation of `x-pos-token` vs Partner Auth middlewares.
     - Structured Pino logging with `AsyncLocalStorage` correlation IDs and secret redaction.

5. **Run Full Automated Checks (Zero Skipped Tests):**
   - Run the linter (e.g., `npm run lint`).
   - Run TypeScript strict typecheck (`npx tsc --noEmit` / `npm run typecheck`).
   - Run unit and integration tests (`Vitest 3` + `Supertest 7`, using Docker Compose MongoDB 8 Replica Set `rs0` for DB tests) covering happy paths, concurrency/idempotency, tenant isolation, and edge cases.
   - Verify **zero skipped tests** (`test.skip`, `it.skip`, `describe.skip`, `.todo`, `xit`, `xdescribe` are strictly forbidden).

6. **Verify Over Live HTTP (When Task Adds or Changes Endpoints):**
   - Start the Express 5 API server locally (e.g., via `tsx`) against the local MongoDB 8 Replica Set (`rs0`).
   - Send real HTTP requests exercising every new or modified endpoint (happy path + key failure cases such as `400`, `401`, `404`, `409`, `429`) and confirm status codes, bilingual `{ en, ar }` envelopes, and persisted DB state.
   - Stop the temporary local server cleanly after verification.

7. **Write `docs/engineering/tasks/T00X/implementation.md` & Report Results:**
   - Write a concise, factual summary in clear English covering:
     - Branch name and task reference (`T00X`)
     - Files created/modified (grouped by module/layer)
     - Automated checks executed (lint, `tsc --noEmit`, unit/integration test counts — confirming 0 skipped)
     - Live HTTP verification summary (endpoints tested and observed status codes, or `N/A` if no HTTP endpoints)
     - Any notable implementation details or deviations (must be zero unapproved deviations)
   - Report the completed summary and verification results to the user.

## What Done Looks Like

- Work lives on a dedicated feature branch (`feat/T00X-<slug>`), never `main`.
- All acceptance criteria in `docs/engineering/tasks/T00X/task.md` are implemented with zero contradictions to `architecture.md`, `database.md`, PRDs, and ADRs.
- Linter, `tsc --noEmit`, and all unit/integration tests pass with **0 failures and 0 skipped tests**.
- All new/modified HTTP endpoints have been verified over live HTTP against the running Express 5 service.
- `docs/engineering/tasks/T00X/implementation.md` is written and concise.

## What Not Done Looks Like

- Writing code while `task.md` still has unresolved `## Open Questions`.
- Implementing directly on `main`.
- Skipping lint, `tsc --noEmit`, integration tests, or live HTTP verification, or leaving any `.skip` test in the suite.
- Breaking Modular Monolith boundaries (deep cross-module imports, Express imports in services, missing `merchantId` filters, floating-point money math).
- Omitting `docs/engineering/tasks/T00X/implementation.md`.

## Suggested Next Step

Run **`code-review-task`** for `T00X` to perform a line-by-line review of the branch diff before opening a PR.
