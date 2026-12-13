# A009: Structured Logging & Safe Financial Data Remediation

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P006](../prds/P006-daily-pos-reconciliation.md)

## Context
Production backend ownership at Nugttah requires rapid root-cause debugging across POS webhooks, background workers, and customer wallet disputes, alongside strict safeguards so that fixing production data anomalies never corrupts financial history or breaks downstream Flutter/POS consumers.

## Decision
- **Structured JSON Logging with Correlation IDs:**
  - Emit all application and worker logs as structured JSON to `stdout`.
  - Attach correlation context to every log line via request-scoped context (`AsyncLocalStorage`): `requestId`, `merchantId`, `branchId` (when present), `idempotencyKey` (when present), and `jobId` (in worker executions).
  - Redact sensitive headers and secrets (`x-pos-token`, `authorization`, credentials) automatically so secrets never appear in logs.
- **Safe Financial Data Remediation:**
  - **Never run destructive `updateOne`/`deleteOne` edits** against `ledger_entries` or `wallets` to fix production discrepancies.
  - All financial corrections must flow strictly through **compensating ledger entries** (paired double-entry adjustment records referencing a reconciliation report or incident ticket ID) or idempotent reconciliation approval workflows.
  - Any operational remediation script must support a `--dry-run` mode, validate pre/post accounting invariants (paired ledger sum = 0), and log an audit summary before mutating state.

## Alternatives Considered
1. **Unstructured `console.log` Output:** Rejected because free-text logs cannot be reliably filtered by `merchantId` or `requestId` during production incidents.
2. **Direct MongoDB Shell Patching for Disputes:** Rejected because manual balance edits break ledger-to-balance equality and destroy audit trails.

## Consequences
- **Positive:** Instant end-to-end request tracing across API and worker logs; auditable, reversible financial corrections that preserve accounting integrity.
- **Negative / Trade-offs:** Requires discipline to propagate correlation context into async worker jobs and to select a structured logger implementation (addressed in [A012](./A012-structured-logger-library.md)).

## Open Questions
None.
