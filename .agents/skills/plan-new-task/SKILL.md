---
name: plan-new-task
description: Plan a new Nugttah Micro-MVP task under docs/engineering/tasks/T00X/task.md, aligned with approved PRDs, ADRs, architecture.md, and database.md, with zero assumptions.
---

# Plan New Task (`plan-new-task`)

Create a thorough, unambiguous engineering task specification in `docs/engineering/tasks/T00X/task.md` before any code is written. **Docs only — do not write application code during planning.**

## Step-by-Step Procedure

1. **Determine the Next Task ID (`T00X`):**
   - Inspect `docs/engineering/tasks/`.
   - If the folder does not exist or contains no `T*` folders, start at `T001`.
   - Otherwise, take the highest numeric ID (`T001`, `T002`, ...) and increment by 1, zero-padded to 3 digits (e.g., `T003`).

2. **Consult Authoritative Project Docs:**
   - Read `docs/engineering/architecture.md` and `docs/engineering/database.md`.
   - Read all relevant PRDs in `docs/prds/` (`P001`–`P006` and any newer PRDs).
   - Read all relevant ADRs in `docs/adrs/` (`A001`–`A014` and any newer ADRs).
   - Every proposed module, route, schema, index, transaction boundary, and error status code must strictly align with these documents—zero contradictions and zero invented features.

3. **Update PRDs / ADRs First When Decisions Change:**
   - If the task introduces a new business rule or alters an existing one, create or update the corresponding PRD (`docs/prds/P00X-*.md`) **before** finalizing `task.md`.
   - If the task introduces a new technical decision or changes an approved one, create or update the corresponding ADR (`docs/adrs/A00X-*.md`) with `Status: Draft`.
   - **Mandatory Confirmation Gate:** Never change an ADR status from `Draft` to `Accepted` without explicit user approval.

4. **Draft `docs/engineering/tasks/T00X/task.md` (in Clear English):**
   Use this exact structure:
   ```markdown
   # T00X: <Concise Task Title>

   ## What
   Clear summary of the exact deliverables, affected modules/files, and explicit out-of-scope items.

   ## Why
   Business and technical rationale with direct links to governing PRDs (`P00X`), ADRs (`A00X`), `architecture.md`, and `database.md`.

   ## How
   Concrete implementation design:
   - Affected Modular Monolith module(s) and public `index.ts` facade contracts (no deep cross-module imports).
   - Layer breakdown (`*.routes.ts`, `*.schema.ts`, `*.controller.ts`, `*.service.ts`, `*.repository.ts`, `*.model.ts`).
   - Database collections, ESR indexes, integer minor-unit conversions, and transaction boundaries (`snapshot`/`majority` + `TransientTransactionError` retry) where applicable.
   - Unit, concurrency, and integration test plan (`Vitest 3` + `Supertest 7`, plus `explain("executionStats")` if adding/modifying critical queries).

   ## API
   HTTP method, path, auth middleware (`x-pos-token` vs Partner Auth), rate limit, required headers (e.g., `Idempotency-Key`), Zod request schema, response shape using Nugttah's bilingual envelope `{ statusCode, message: { en, ar }, data }`, and exact status codes (`200`, `400`, `401`, `404`, `409`, `429`). Write `N/A — no HTTP endpoints added or changed.` if the task has no HTTP surface.

   ## Acceptance Criteria
   - **AC1:** ...
   - **AC2:** ...

   ## Open Questions
   List any unresolved ambiguities here, or `None.` once all questions are answered.
   ```

5. **Zero Assumptions — Resolve Open Questions in Arabic:**
   - Never guess on ambiguous requirements, edge cases, contract fields, or architectural trade-offs.
   - Put every ambiguity under `## Open Questions` in `task.md`.
   - Ask the user **in Arabic** with concrete numbered options and your explicit recommendation, then **wait** for the user's decision.
   - Once the user responds, update `docs/engineering/tasks/T00X/task.md` (and any Draft PRD/ADR if confirmed) so that `## Open Questions` reads `None.` with zero unresolved items remaining.

## What Done Looks Like

- `docs/engineering/tasks/T00X/task.md` exists with the next sequential `T00X` ID and all required sections (`# T00X: <title>`, `## What`, `## Why`, `## How`, `## API`, `## Acceptance Criteria`, `## Open Questions`).
- Plan is 100% consistent with `architecture.md`, `database.md`, `docs/prds/`, and `docs/adrs/`.
- Any required PRD/ADR updates are written and user-confirmed (no unilateral `Draft → Accepted` ADR changes).
- `## Open Questions` has **zero** unresolved items.
- Zero application code was written.

## What Not Done Looks Like

- Assumptions silently baked into `task.md` instead of asking the user in Arabic.
- Any unresolved item left in `## Open Questions`.
- Contradictions with `architecture.md`, `database.md`, `docs/prds/`, or `docs/adrs/`.
- Changing an ADR status from `Draft` to `Accepted` without asking the user.
- Starting implementation code before planning is complete.

## Suggested Next Step

Once `docs/engineering/tasks/T00X/task.md` has zero open questions, run **`implement-task`** for `T00X`.
