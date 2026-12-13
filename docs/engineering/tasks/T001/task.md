# T001: Project Bootstrap, Core Platform Kernel, Docker & CI

## What

Bootstrap the Nugttah Micro-MVP TypeScript/Node.js 24 Modular Monolith repository, core shared platform kernel (`src/platform/`), process entry points (`src/app.ts`, `src/server.ts`, `src/worker.ts`), containerization (`Dockerfile`, `docker-compose.yml`), and GitHub Actions CI pipeline (`.github/workflows/ci.yml`).

### Deliverables
- **Repository & Build Tooling:**
  - `.nvmrc` pinning Node.js `24` LTS and `package.json` with explicit `engines.node` (`>=24.0.0 <25.0.0`), pinned major dependency versions (zero `"latest"`), and standard scripts (`dev`, `dev:worker`, `build`, `start`, `start:worker`, `typecheck`, `lint`, `format`, `format:check`, `test`, `test:unit`, `test:integration`).
  - `tsconfig.json` (TypeScript 5, `strict: true`, `noUncheckedIndexedAccess: true`, strict null safety, source maps emitting to `dist/`).
  - **ESLint 9** (Flat Config `eslint.config.mjs` + `typescript-eslint` 8 + `eslint-config-prettier`) & **Prettier 3** (`.prettierrc`, `.prettierignore`), including import-restriction rules enforcing Modular Monolith boundaries (`architecture.md` §3.3).
  - `vitest.config.ts` configured for unit and MongoDB Replica Set integration tests (`Vitest 3` + `Supertest 7`).
  - `.env.example`, `.gitignore`, `.dockerignore`.
- **Core Platform Kernel (`src/platform/`):**
  - `src/platform/config/env.ts` — Zod 4 validated environment configuration (`NODE_ENV`, `PORT`, `MONGODB_URI`, `LOG_LEVEL`, etc.).
  - `src/platform/logging/logger.ts` — Pino 9 structured JSON logger with `AsyncLocalStorage` correlation mixin (`requestId`, `merchantId`, `branchId`, `idempotencyKey`, `jobId`) and automatic secret redaction (`req.headers["x-pos-token"]`, `req.headers.authorization`).
  - `src/platform/logging/request-context.middleware.ts` — `pino-http` 10 + `AsyncLocalStorage` request-scoped context middleware generating/propagating `x-request-id`.
  - `src/platform/http/envelope.ts` — Nugttah bilingual response envelope builder (`{ statusCode, message: { en, ar }, data }`).
  - `src/platform/http/validate.middleware.ts` — Zod 4 validation middleware for `body`, `params`, `query`, and `headers`.
  - `src/platform/errors/app-error.ts` — Typed domain error hierarchy with HTTP status codes and bilingual `{ en, ar }` messages (`400`, `401`, `403`, `404`, `409`, `429`, `500`, `503`).
  - `src/platform/errors/error-handler.middleware.ts` — Express 5 global error handler mapping `AppError`, `ZodError`, MongoDB `E11000` duplicate-key errors, and unexpected errors into the unified bilingual envelope.
  - `src/platform/database/mongo.client.ts` — Mongoose 8 connection manager (`strictQuery: true`, `autoIndex: process.env.NODE_ENV !== "production"`, graceful disconnect, readiness check).
  - `src/platform/database/transaction.helper.ts` — `withTransactionRetry` enforcing `readConcern: { level: "snapshot" }`, `writeConcern: { w: "majority" }`, `readPreference: "primary"`, and up to 5 retry attempts with exponential backoff + jitter on `TransientTransactionError` / `UnknownTransactionCommitResult`.
- **Process Entry Points & Health Surface:**
  - `src/app.ts` — Express 5 app assembly (JSON parser, request context/logger, `GET /health`, `GET /ready`, 404 fallback, global error handler).
  - `src/server.ts` — API server entry point with MongoDB connection and graceful `SIGINT`/`SIGTERM` shutdown.
  - `src/worker.ts` — Background worker process skeleton with MongoDB connection, structured logging, and graceful `SIGINT`/`SIGTERM` shutdown.
- **Docker & Local Infrastructure:**
  - `Dockerfile` — Multi-stage Node.js 24 LTS image (builder stage running `tsc` + minimal production runtime stage running as non-root `node` user, supporting both `dist/server.js` and `dist/worker.js`).
  - `docker-compose.yml` — Default services: `mongo` (MongoDB 8 single-node Replica Set `rs0`) + `mongo-init` (one-shot sidecar per `A014`); optional `profiles: ["app"]` services: `api` and `worker` built from `Dockerfile`.
- **CI Pipeline:**
  - `.github/workflows/ci.yml` — Full verification pipeline on pushes and pull requests to `main`: `lint` + `typecheck` + `build` + unit & MongoDB 8 Replica Set (`rs0`) integration tests + `docker build .` check.

### Explicitly Out of Scope
- Domain modules (`pos-sync`, `orders`, `wallet-ledger`, `wiser-analytics`, `reconciliation`) and their Mongoose models/endpoints.
- Domain-facing platform utilities deferred to `T002`: `src/platform/money/minor-units.ts`, `src/platform/auth/` (`pos-auth.middleware.ts`, `partner-auth.middleware.ts`), `src/platform/http/rate-limit.middleware.ts`, and `src/platform/outbox/`.
- Production deployment manifests (Kubernetes/Terraform/cloud IaC).

---

## Why

Before implementing any domain module (`pos-sync`, `orders`, `wallet-ledger`, `wiser-analytics`, `reconciliation`), the repository must establish a reproducible Node.js 24 LTS + TypeScript 5 runtime, strict linting and Modular Monolith boundary enforcement, a transaction-ready MongoDB 8 Replica Set (`rs0`), bilingual HTTP envelope/error handling, structured Pino logging with secret redaction, containerization, and automated CI verification.

### Governing Documents
- **PRD:** [P001 — Merchant Isolation, Bilingual Messaging & Currency Precision](../../../prds/P001-merchant-isolation-and-currency.md)
- **ADRs:**
  - [A001 — Runtime & Language (Node.js 24 LTS + TypeScript 5)](../../../adrs/A001-runtime-and-language.md)
  - [A002 — HTTP Framework, Validation & Response Envelope (Express 5 + Zod 4)](../../../adrs/A002-http-and-validation.md)
  - [A003 — Database & ODM (MongoDB 8 Replica Set + Mongoose 8)](../../../adrs/A003-database-and-odm.md)
  - [A005 — Modular Monolith Architecture](../../../adrs/A005-architecture-style.md)
  - [A006 — Money Precision, Ledger & Wallet Hold (Transaction Retry Policy)](../../../adrs/A006-money-ledger-and-wallet-hold.md)
  - [A009 — Structured Logging & Safe Financial Data Remediation](../../../adrs/A009-observability-and-safe-data-correction.md)
  - [A011 — Test Framework & MongoDB Integration Test Strategy](../../../adrs/A011-test-framework-and-integration-strategy.md)
  - [A012 — Structured Logger Library (Pino 9 + `pino-http` 10)](../../../adrs/A012-structured-logger-library.md)
  - [A013 — TypeScript Dev Runner & Build Tooling (`tsx` 4 + `tsc`)](../../../adrs/A013-typescript-runner-and-build-tooling.md)
  - [A014 — Docker Compose MongoDB 8 Replica Set Initialization](../../../adrs/A014-docker-replica-set-initialization.md)
- **Engineering Docs:** [architecture.md](../../architecture.md), [database.md](../../database.md)

---

## How

### 1. Modular Monolith & Kernel Boundaries
- All bootstrap code lives strictly inside `src/platform/` and the three process entry points (`src/app.ts`, `src/server.ts`, `src/worker.ts`) matching `architecture.md` §3.4.
- `src/platform/` has **zero** imports from `src/modules/*`.
- ESLint 9 (`eslint.config.mjs` with `typescript-eslint` 8 + Prettier 3) enforces:
  - Strict TypeScript lint rules (no unused vars, no floating promises, explicit safety).
  - Architectural boundary rules via `no-restricted-imports`:
    - `src/platform/**` cannot import from `src/modules/**`.
    - `src/modules/*/*.service.ts` cannot import `express`.
    - `src/modules/*/*.controller.ts` cannot import `mongoose` or `*.model` / `*.repository`.
    - Cross-module deep imports into `src/modules/<other>/*` (bypassing `index.ts`) are forbidden.

### 2. Core Platform Components
- **`src/platform/config/env.ts`:** Parses `process.env` through Zod 4 at startup and fails fast with a clear validation error if required variables are missing or invalid.
- **`src/platform/logging/logger.ts` & `request-context.middleware.ts`:**
  - `AsyncLocalStorage<RequestContext>` stores `{ requestId, merchantId?, branchId?, idempotencyKey?, jobId? }`.
  - Pino 9 `mixin()` reads the active `AsyncLocalStorage` store on every log call.
  - Pino `redact` strips `req.headers["x-pos-token"]`, `req.headers.authorization`, and nested credential fields.
  - `pino-http` 10 binds `x-request-id` (reusing incoming header if valid or generating a UUID) and echoes `x-request-id` on HTTP responses.
  - Raw JSON output in test and production; optional `pino-pretty` 13 in local dev only.
- **`src/platform/http/envelope.ts`, `validate.middleware.ts`, `src/platform/errors/app-error.ts`, `error-handler.middleware.ts`:**
  - `buildEnvelope(statusCode, message, data)` enforces `{ statusCode, message: { en, ar }, data }`.
  - `validate({ body?, params?, query?, headers? })` validates via Zod 4 and forwards `ZodError` to the global error handler (`400 Bad Request`).
  - `errorHandler` maps:
    - `AppError` → its `statusCode` + `{ en, ar }` message (`data: null` or structured details when appropriate).
    - `ZodError` → `400` with bilingual validation message + field issues.
    - MongoDB `E11000` → `409 Conflict` with bilingual duplicate-conflict message.
    - Unhandled errors → `500 Internal Server Error` (logged with stack trace via Pino; never leaking stack traces to clients).
- **`src/platform/database/mongo.client.ts` & `transaction.helper.ts`:**
  - Configures `mongoose.set("strictQuery", true)` and `autoIndex: env.NODE_ENV !== "production"`.
  - Exposes `connectMongo()`, `disconnectMongo()`, and `checkMongoReadiness()` (executes MongoDB `ping` + replica-set primary/writable check for `GET /ready`).
  - `withTransactionRetry(fn)` opens a Mongoose `ClientSession`, runs the transaction with `{ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" }`, and retries up to 5 attempts with bounded exponential backoff + jitter (`25ms`, `50ms`, `100ms`, `200ms`, `400ms`) exclusively on `TransientTransactionError` or `UnknownTransactionCommitResult`. Non-transient errors abort immediately without retry.

### 3. Docker & Local Replica Set (`A014`)
- **`Dockerfile`:** Multi-stage build using `node:24-slim`:
  - Stage 1 (`build`): `npm ci`, copy `tsconfig.json` + `src/`, run `npm run build` (`tsc` → `dist/`).
  - Stage 2 (`runtime`): `NODE_ENV=production`, `npm ci --omit=dev`, copy `dist/`, run as non-root `node` user, expose `3000`, default `CMD ["node", "dist/server.js"]` (overridable to `["node", "dist/worker.js"]` for the worker container).
- **`docker-compose.yml`:**
  - **Default services (`docker compose up -d`):**
    - `mongo`: `mongo:8` started with `mongod --replSet rs0 --bind_ip_all`, port `27017:27017`, persistent volume, and `mongosh` healthcheck.
    - `mongo-init`: `mongo:8`, `restart: "no"`, `depends_on: mongo (service_healthy)`, runs idempotent `rs.status()` / `rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "localhost:27017" }] })` and exits `0`.
  - **Profiled app services (`docker compose --profile app up -d --build`):**
    - `api`: built from `Dockerfile`, runs `node dist/server.js`, depends on `mongo` healthy and `mongo-init` completed successfully, configured to connect cleanly to `mongo:27017` (`directConnection=true` so single-node `rs0` advertised as `localhost:27017` works seamlessly from both host and container networks).
    - `worker`: built from `Dockerfile`, runs `node dist/worker.js`, shares the same `mongo` dependency and connection config.

### 4. GitHub Actions CI (`.github/workflows/ci.yml`)
- Triggers on `push` to `main` and `pull_request` targeting `main`.
- Uses `actions/checkout@v4` and `actions/setup-node@v4` pinned to Node.js `24` with npm cache (`npm ci`).
- Runs the full verification suite:
  1. `npm run lint` (ESLint 9 + boundary rules) and `npm run format:check` (Prettier 3)
  2. `npm run typecheck` (`tsc --noEmit`)
  3. `npm run build` (`tsc`)
  4. **Unit & Integration Tests:** Starts a `mongo:8` container with `--replSet rs0`, initializes `rs0` idempotently via `mongosh`, and executes `npm test` (`Vitest 3` + `Supertest 7`) against the dedicated test database.
  5. **Docker Build Verification:** Runs `docker build .` to verify the production multi-stage `Dockerfile` builds cleanly.

### 5. Test Plan (`Vitest 3` + `Supertest 7`)
- **Unit Tests:**
  - `env.ts` validation (valid defaults, missing/invalid values fail fast).
  - `envelope.ts` and `error-handler.middleware.ts` (`AppError`, `ZodError` → `400`, `E11000` → `409`, unknown error → `500`, 404 route fallback).
  - `validate.middleware.ts` (valid/invalid `body`, `params`, `query`, `headers`).
  - `logger.ts` redaction verification (`x-pos-token` and `authorization` never appear in serialized log output) and `AsyncLocalStorage` correlation field injection.
  - `transaction.helper.ts` retry behavior (retries up to 5 times on `TransientTransactionError` / `UnknownTransactionCommitResult`, aborts immediately on non-transient errors).
- **Integration Tests (against Docker Compose MongoDB 8 Replica Set `rs0`):**
  - `GET /health` via `Supertest 7`, verifying `200`, bilingual `{ statusCode, message: { en, ar }, data }` envelope, and `x-request-id` header.
  - `GET /ready` via `Supertest 7`, verifying `200` when connected to MongoDB 8 Replica Set `rs0` primary and `503` in the bilingual envelope when MongoDB is unavailable.
  - Real MongoDB 8 ACID transaction commit and rollback verification through `withTransactionRetry` on a temporary test collection in the dedicated test database.
- **Zero skipped tests** across the entire suite.

---

## API

### `GET /health` (Liveness)
- **Auth:** Public (no auth middleware).
- **Rate Limit:** None (infrastructure probe).
- **Request Schema:** None.
- **Response (`200 OK`):**
  ```json
  {
    "statusCode": 200,
    "message": {
      "en": "Service is healthy",
      "ar": "الخدمة تعمل بشكل سليم"
    },
    "data": {
      "status": "ok",
      "timestamp": "2026-12-13T12:00:00.000Z"
    }
  }
  ```

### `GET /ready` (Readiness)
- **Auth:** Public (no auth middleware).
- **Rate Limit:** None (infrastructure probe).
- **Request Schema:** None.
- **Responses:**
  - **`200 OK`** — MongoDB 8 Replica Set `rs0` responds to `ping` and primary is writable:
    ```json
    {
      "statusCode": 200,
      "message": {
        "en": "Service is ready",
        "ar": "الخدمة جاهزة لاستقبال الطلبات"
      },
      "data": {
        "status": "ready",
        "database": "connected",
        "replicaSet": "rs0",
        "timestamp": "2026-12-13T12:00:00.000Z"
      }
    }
    ```
  - **`503 Service Unavailable`** — MongoDB is disconnected or unreachable:
    ```json
    {
      "statusCode": 503,
      "message": {
        "en": "Service is not ready",
        "ar": "الخدمة غير جاهزة حالياً"
      },
      "data": null
    }
    ```

### Unmatched Route Fallback (`*`)
- **Response (`404 Not Found`):**
  ```json
  {
    "statusCode": 404,
    "message": {
      "en": "Route not found",
      "ar": "المسار غير موجود"
    },
    "data": null
  }
  ```

---

## Acceptance Criteria

- **AC1:** Running `npm ci`, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build`, and `npm test` succeeds locally on Node.js 24 LTS with **0 errors and 0 skipped tests**.
- **AC2:** ESLint 9 Flat Config + `typescript-eslint` 8 + Prettier 3 are configured and enforce Modular Monolith import boundaries (`src/platform/` isolated from `src/modules/`, no `express` in services, no `mongoose`/models in controllers, no deep cross-module imports).
- **AC3:** `docker compose up -d` starts MongoDB 8 as Replica Set `rs0` via the one-shot `mongo-init` sidecar (`exit 0`) with zero manual `rs.initiate()` steps; `docker compose --profile app up -d --build` builds and starts `api` and `worker` connected to `mongo`.
- **AC4:** `docker build .` builds a clean multi-stage production image running as a non-root `node` user capable of running both `dist/server.js` and `dist/worker.js`.
- **AC5:** Express 5 global error handler and Zod 4 validation middleware return Nugttah's unified bilingual envelope `{ statusCode, message: { en, ar }, data }` for `200`, `400`, `404`, `409`, `500`, and `503` responses.
- **AC6:** Pino 9 + `pino-http` 10 logs structured JSON with `AsyncLocalStorage` correlation fields (`requestId`) and strictly redacts `x-pos-token` and `authorization` headers.
- **AC7:** `withTransactionRetry` successfully commits and rolls back real multi-document ACID transactions against the local MongoDB 8 Replica Set `rs0` and retries `TransientTransactionError` / `UnknownTransactionCommitResult` up to 5 times with exponential backoff + jitter.
- **AC8:** `.github/workflows/ci.yml` runs `lint`, `format:check`, `typecheck`, `build`, unit + MongoDB 8 Replica Set integration tests, and `docker build .` on pushes and pull requests to `main`.
- **AC9:** Live HTTP verification against the running Express 5 server confirms `GET /health` (`200`), `GET /ready` (`200`), unknown route (`404`), `x-request-id` header, and bilingual JSON envelopes.

---

## Open Questions

None.
