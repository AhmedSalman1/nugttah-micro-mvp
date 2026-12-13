---
name: finalize-task
description: Finalize a reviewed Nugttah Micro-MVP task T00X by verifying gates, committing and pushing the feature branch, opening a GitHub PR with gh CLI, watching CI until green, and merging only after explicit user approval.
---

# Finalize Task (`finalize-task`)

Ship a reviewed task `T00X` safely via a GitHub Pull Request, confirm CI is green, and merge to `main` only after explicit user approval.

## Step-by-Step Procedure

1. **Verify Pre-Flight Gates:**
   - Read `docs/engineering/tasks/T00X/review.md` and confirm **zero unresolved `Blocking` findings**. If any `Blocking` finding is unresolved, **STOP** and resolve it via `code-review-task` first.
   - Confirm the active git branch is the task's dedicated feature branch (e.g., `feat/T00X-<slug>`), **never `main`**.
   - Run the linter, TypeScript typecheck (`npx tsc --noEmit` / `npm run typecheck`), and the full unit/integration test suite. Confirm 100% pass with **zero skipped tests**.

2. **Commit & Push the Feature Branch:**
   - Inspect `git status` and `git diff --stat` to verify only intended files are included (no `.env` files, secrets, or scratch artifacts).
   - Ensure `docs/engineering/tasks/T00X/task.md`, `implementation.md`, and `review.md` are up to date and staged alongside the implementation and tests.
   - Commit with a clear English message referencing `T00X` (e.g., `feat(T00X): <concise summary>`).
   - Push the branch to `origin` (`git push -u origin <branch>`).

3. **Open GitHub Pull Request (`gh pr create`):**
   - Create the PR targeting `main` via GitHub CLI (`gh pr create`).
   - Use a clear English title referencing `T00X` and a structured PR body containing:
     - Summary of changes (`What` & `Why`)
     - Links/references to `docs/engineering/tasks/T00X/task.md`, `implementation.md`, and `review.md`
     - Verification summary (lint, `tsc --noEmit`, test results, live HTTP verification)

4. **Wait for CI Checks to Pass (`gh pr checks --watch`):**
   - Run `gh pr checks --watch` and wait for all CI checks to complete.
   - If any check fails:
     1. Inspect the failure logs (`gh run view --log-failed`).
     2. Diagnose and fix the root cause locally.
     3. Re-run local lint, `tsc --noEmit`, and tests.
     4. Commit and push the fix to the feature branch.
     5. Re-run `gh pr checks --watch` until **every** check is green.

5. **STOP & Request Explicit Merge Approval:**
   - Once all CI checks are green, **STOP immediately**.
   - Share the PR link and CI check status with the user, and ask for explicit approval to merge.
   - **Hard Rule:** Never run `gh pr merge` without the user's explicit go-ahead.

6. **Merge & Sync `main` (Only After User Approves):**
   - Run `gh pr merge --squash --delete-branch`.
   - Switch back to `main` (`git checkout main`) and pull the latest changes (`git pull --ff-only origin main`).
   - Confirm a clean working tree on `main`.

## What Done Looks Like

- `docs/engineering/tasks/T00X/review.md` has zero unresolved `Blocking` findings.
- Linter, `tsc --noEmit`, and all tests pass locally and in GitHub Actions CI.
- Feature branch is committed, pushed, and opened as a clear English PR referencing `T00X`.
- All CI checks are green via `gh pr checks --watch`.
- After explicit user approval, PR is squash-merged with `--delete-branch`, and local workspace is switched back to up-to-date `main`.

## What Not Done Looks Like

- Opening a PR while `Blocking` findings remain unresolved in `review.md` or local checks fail.
- Pushing directly to `main`.
- Ignoring failing CI checks or handing off a red PR.
- Merging the PR (`gh pr merge`) without explicit user approval.
- Leaving the local repo on a deleted feature branch instead of switching back to synced `main`.

## Suggested Next Step

Run **`plan-new-task`** to plan the next sequential task (`T00(X+1)`) from up-to-date `main`.
