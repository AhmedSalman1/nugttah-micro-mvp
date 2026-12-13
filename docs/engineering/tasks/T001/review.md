# T001 Code Review Report

- **Task Reference:** [docs/engineering/tasks/T001/task.md](./task.md)
- **Implementation Summary:** [docs/engineering/tasks/T001/implementation.md](./implementation.md)
- **Branch Reviewed:** `feat/T001-project-bootstrap-ci`
- **Review Scope:** Full line-by-line review of all 32 added source, configuration, Docker, CI, and test files against `architecture.md`, `database.md`, TypeScript/Vitest standards, and Nugttah's bilingual envelope (`A002`).
- **Status:** **Approved — All Findings Resolved** (`0 unresolved Blocking`, `0 unresolved Minor`, `0 unresolved Nit`)

---

## Summary by Review Dimension

| Dimension | Status | Notes |
| :--- | :--- | :--- |
| **Strict TypeScript & Test Hygiene** | Pass | `strict: true`, `noUncheckedIndexedAccess: true`, Zod 4 `z.infer`, zero `any`, zero `@ts-ignore`, 25 tests across 7 files with 0 failures and 0 skipped. Added `eslint-boundaries.test.ts` and expanded `envelope-and-errors.test.ts`. |
| **Architecture Compliance (`architecture.md`)** | Pass | `B1` resolved (ESLint 9 Flat Config boundary rules composed properly and verified with programmatic tests); `M1` resolved (`createRequestContextMiddleware` mounted before `express.json()`). |
| **Database & Financial Safety (`database.md`)** | Pass | `strictQuery: true`, `autoIndex: nodeEnv !== "production"`, `withTransactionRetry` uses `snapshot` / `majority` / `primary` with 5-attempt exponential backoff + jitter on `TransientTransactionError` / `UnknownTransactionCommitResult` / `WriteConflict`. |
| **Nugttah Bilingual Envelope (`A002`)** | Pass | Unified `{ statusCode, message: { en, ar }, data }` across `200`, `400`, `404`, `409`, `413`, `500`, `503`; `M2` resolved (`413` bilingual mapping + `res.headersSent` delegation). |
| **Docker, Graceful Shutdown & CI** | Pass | Multi-stage non-root `Dockerfile`, `mongo` + one-shot `mongo-init` `rs0` compose setup, CI pipeline with explicit MongoDB readiness timeout (`N2`), and keep-alive-safe HTTP graceful shutdown (`M3`). |

---

## Blocking Findings

### `B1` — ESLint 9 Flat Config overwrites service/controller boundary rules and blocks valid ESM facade & platform imports

- **File:** `eslint.config.mjs` (lines 55–112)
- **Violated Rule / Reference:** `docs/engineering/tasks/T001/task.md` (AC2, §1); `docs/engineering/architecture.md` (§3.2–§3.3).
- **Concrete Impact:**
  1. In ESLint 9 Flat Config, later config objects declaring the same rule (`no-restricted-imports`) **replace** earlier definitions for matching files instead of merging them. Because the catch-all `src/modules/**/*.ts` block came *after* `*.service.ts` and `*.controller.ts`, it silently overwrote both blocks.
  2. Under `tsconfig.json`'s `"moduleResolution": "NodeNext"`, `group: ["../*/*", "../../*/modules/*/*"]` rejected valid ESM facade imports (`../wallet-ledger/index.js`) and shared kernel imports (`../../platform/...`).
- **Resolution:** **Resolved.** Reordered the `src/modules/**/*.ts` base block before the specialized `*.service.ts` and `*.controller.ts` blocks, composed a shared regex-based `deepCrossModulePatterns` rule into all three blocks (explicitly allowing `../*/index.js`, `../*/index.ts`, and `../../platform/**`), expanded controller patterns to catch same-directory `./*.model.js` / `./*.repository.js` imports, and added [tests/unit/platform/eslint-boundaries.test.ts](../../../../tests/unit/platform/eslint-boundaries.test.ts) verifying all 4 architectural boundary rules.

---

## Minor Findings

### `M1` — `express.json()` is mounted before `createRequestContextMiddleware` in `src/app.ts`

- **File:** `src/app.ts` (lines 25–26)
- **Violated Rule / Reference:** `docs/engineering/architecture.md` (§3.1 — `MW1: Request ID & Logger` must be first); `docs/engineering/tasks/T001/task.md` (AC6).
- **Concrete Impact:** Malformed JSON (`400`) or oversized payload (`413`) errors from `express.json()` bypassed request-context initialization, omitting `x-request-id` and correlation logging.
- **Resolution:** **Resolved.** Mounted `createRequestContextMiddleware(appLogger)` before `express.json({ limit: "2mb" })` in `src/app.ts`, and added a unit test in `tests/unit/platform/envelope-and-errors.test.ts` verifying `x-request-id` is echoed on malformed JSON `400` responses.

### `M2` — Missing `413 PayloadTooLargeError` mapping and `res.headersSent` delegation in global error handler

- **File:** `src/platform/errors/error-handler.middleware.ts` (lines 25–28, 59–71)
- **Violated Rule / Reference:** `docs/engineering/architecture.md` (§3.1); Express 5 error-handling contract; `A002` bilingual envelope.
- **Concrete Impact:** Requests exceeding `2mb` returned `500` instead of a bilingual `413` envelope, and `res.headersSent` returned early without delegating to `next(err)`.
- **Resolution:** **Resolved.** Delegated `res.headersSent` to `next(err)`, mapped `entity.too.large` / `status === 413` to a `413` bilingual envelope, and added a unit test in `tests/unit/platform/envelope-and-errors.test.ts`.

### `M3` — Graceful HTTP shutdown does not close idle keep-alive connections or bound shutdown timeout

- **File:** `src/server.ts` (lines 26–40)
- **Violated Rule / Reference:** `docs/engineering/tasks/T001/task.md` (Deliverables — graceful `SIGINT`/`SIGTERM` shutdown).
- **Concrete Impact:** Idle HTTP keep-alive sockets could delay `server.close()` past Docker's `SIGTERM` grace window before `disconnectMongo()` ran.
- **Resolution:** **Resolved.** Added `server.closeIdleConnections()` and a bounded 10-second `.unref()`'d force-exit timer cleared after `disconnectMongo()` completes.

---

## Nit Findings

### `N1` — Repeated `req as Request & { id?: string }` type assertions

- **File:** `src/platform/logging/request-context.middleware.ts` (lines 24, 36)
- **Resolution:** **Resolved.** Removed redundant casts and used `pino-http`'s typed `req.id` directly.

### `N2` — Silent loop fallthrough on MongoDB startup wait in CI

- **File:** `.github/workflows/ci.yml` (lines 48–53)
- **Resolution:** **Resolved.** Added `mongo_ready` tracking to the wait loop so CI fails fast with an explicit error message if `mongo-ci` does not become reachable within 30 seconds.

---

## Final Re-Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Linter & Boundary Rules | `npm run lint` | Passed (0 errors, 0 warnings) |
| Formatting | `npm run format:check` | Passed (all matched files formatted) |
| TypeScript Strict Typecheck | `npm run typecheck` (`tsc --noEmit`) | Passed |
| Production Build | `npm run build` (`tsc -p tsconfig.build.json`) | Passed |
| Unit & Integration Tests | `npm test` (`vitest run`) | **7 files passed, 25 tests passed, 0 failed, 0 skipped** |
