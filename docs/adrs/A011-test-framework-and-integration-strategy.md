# A011: Test Framework & MongoDB Integration Test Strategy

- **Status:** Accepted
- **Related ADRs:** [A001](./A001-runtime-and-language.md), [A003](./A003-database-and-odm.md), [A006](./A006-money-ledger-and-wallet-hold.md), [A007](./A007-idempotency-rate-limiting-and-menu-sync.md)

## Context
The Micro-MVP relies heavily on MongoDB 8 ACID transactions, concurrent race-condition tests (e.g., simultaneous `reward-redeem` and wallet hold exhaustion), `409 Conflict` duplicate-key handling, `bulkWrite` menu sync, and `explain()` index verification. We need a fast TypeScript-native test runner and a reliable MongoDB Replica Set integration test setup.

## Decision
- **Test Runner & HTTP Assertions:** Use **Vitest 3** + **Supertest 7** for unit, concurrency, and end-to-end HTTP integration tests.
- **Integration Test Database:** Run integration tests against a **dedicated test database** on the local **Docker Compose MongoDB 8 Replica Set** (`rs0`), isolating test collections from development data while validating real ACID transactions, unique indexes, and `explain("executionStats")` plans.

## Alternatives Considered
- **Test Runner:**
  1. **Jest 29 + `ts-jest` 29 + Supertest 7:** Industry standard, but slower TypeScript/ESM configuration overhead compared to Vitest 3.
  2. **Node.js 24 Built-in `node:test` + Supertest 7:** Zero test-runner dependencies, but less ergonomic mocking, watch mode, and coverage reporting than Vitest 3.
- **MongoDB Integration Test Database:**
  1. **`mongodb-memory-server` 10 (`MongoMemoryReplSet`):** Self-contained without Docker running, but downloads a large MongoDB binary and can be slower/flakier on Windows for Replica Set startup.

## Consequences
- **Positive:** Fast TypeScript-native test execution; zero binary-download flakiness on Windows; 100% parity with MongoDB 8 Replica Set transactions and query plans.
- **Negative / Trade-offs:** Docker Compose MongoDB 8 must be running before executing integration tests (unit tests remain runnable completely offline).

## Open Questions
None — all open questions resolved (`A011-Q1`: Vitest 3 + Supertest 7; `A011-Q2`: dedicated test DB on Docker Compose MongoDB 8 Replica Set).
