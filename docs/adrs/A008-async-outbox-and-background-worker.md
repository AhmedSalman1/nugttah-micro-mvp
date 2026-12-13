# A008: MongoDB Transactional Outbox & Background Worker

- **Status:** Accepted
- **Related PRDs:** [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P004](../prds/P004-reward-redemption-and-wallet-hold.md), [P005](../prds/P005-wiser-merchant-analytics.md), [P006](../prds/P006-daily-pos-reconciliation.md)

## Context
Side effects such as updating Wiser daily rollups, sweeping expired wallet holds, running daily POS reconciliation, or dispatching downstream webhooks must never slow down or fail live POS requests—nor be lost if the API process crashes right after committing a database write. At the same time, introducing Redis, RabbitMQ, or SQS in a Micro-MVP adds operational complexity without proportional benefit.

## Decision
- **No Redis / SQS in MVP:** Keep infrastructure minimal (API + MongoDB 8 Replica Set only).
- **MongoDB Transactional Outbox (`outbox_jobs`):**
  - Enqueue asynchronous work into an `outbox_jobs` collection **inside the same MongoDB ACID transaction** as the domain mutation (e.g., `order-create`), guaranteeing at-least-once delivery with zero dual-write inconsistency.
- **Background Worker Loop:**
  - **Atomic Claim:** Worker claims due jobs (`status: "pending"`, `nextRunAt <= now`) atomically via `findOneAndUpdate`, setting `status: "processing"`, `lockedAt`, and `workerId`.
  - **Exponential Backoff:** Failed jobs increment `attempts` and reschedule `nextRunAt` with exponential backoff + jitter.
  - **Stale-Lock Recovery:** Jobs stuck in `processing` past a lock timeout (e.g., due to a worker crash) are reclaimed automatically so the worker is self-healing.
  - **Dead-Letter Queue (DLQ):** Jobs exceeding `maxAttempts` transition to `dead_letter` with the last error captured for inspection and manual replay.
  - **Scheduled Periodic Tasks:** The same worker process runs the **Wallet Hold Sweeper** (releasing expired 15-minute holds), **Wiser Daily Rollup**, and **Daily POS Reconciliation** trigger.

## Alternatives Considered
1. **Redis + BullMQ:** Mature job queue, but introduces a second stateful infrastructure service and still requires an outbox pattern to avoid dual-write bugs between MongoDB and Redis.
2. **AWS SQS / EventBridge:** Great in production cloud, but unnecessary external cloud dependency for a self-contained local Micro-MVP.
3. **Fire-and-Forget Promises inside Express Handlers:** Rejected because in-flight work is silently lost on process restart or crash.

## Consequences
- **Positive:** Zero extra infrastructure beyond MongoDB 8; transactional atomicity between business writes and async jobs; full self-healing and DLQ visibility.
- **Negative / Trade-offs:** Polling MongoDB has slightly higher latency than push-based brokers (acceptable for async rollups, reconciliation, and hold expiry) and requires an index on `{ status: 1, nextRunAt: 1 }`.

## Open Questions
None.
