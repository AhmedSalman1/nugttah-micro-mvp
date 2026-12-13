# A014: Docker Compose MongoDB 8 Replica Set Initialization

- **Status:** Accepted
- **Related ADRs:** [A003](./A003-database-and-odm.md), [A011](./A011-test-framework-and-integration-strategy.md)

## Context
[A003](./A003-database-and-odm.md) requires MongoDB 8 running as a single-node Replica Set (`rs0`) in Docker Compose so ACID transactions work locally and in tests. Starting `mongod --replSet rs0` alone is not enough—`rs.initiate()` must run once idempotently before the API or test suite can open transactions, and host connectivity (`directConnection=true` / advertised hostname `localhost:27017`) must work smoothly on Windows Docker Desktop.

## Decision
- **One-Shot `mongo-init` Sidecar Container:** Include a dedicated `mongo-init` service in `docker-compose.yml` (`restart: "no"`) that depends on `mongo` reaching healthy state, runs an idempotent `mongosh` script checking `rs.status()` and calling `rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "localhost:27017" }] })` if uninitialized, and exits cleanly with code `0`.
- **Single-Command Local Setup:** A single `docker compose up -d` brings up a transaction-ready MongoDB 8 Replica Set accessible from both host-run Node.js processes and integration tests.

## Alternatives Considered
1. **MongoDB Healthcheck Self-Init Command:** Runs `rs.status() || rs.initiate(...)` inside the `mongo` service's own `healthcheck` block—fewer containers, but couples healthchecks with state mutation.
2. **Manual Script (`npm run db:init`):** Simple `docker-compose.yml`, but adds a manual step developers or CI can forget.

## Consequences
- **Positive:** Zero manual bootstrap steps; clean separation between database healthcheck and Replica Set initialization; works reliably on Windows Docker Desktop, macOS, and Linux.
- **Negative / Trade-offs:** Adds one transient `mongo-init` container entry in `docker compose ps -a` (exited `0`).

## Open Questions
None — all open questions resolved (`A014-Q1`: one-shot `mongo-init` sidecar container in `docker-compose.yml`).
