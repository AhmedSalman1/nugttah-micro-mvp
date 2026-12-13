# A001: Runtime & Language (Node.js 24 LTS + TypeScript 5)

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md)

## Context
Nugttah's backend stack is centered on Node.js with TypeScript adoption for type safety across POS webhooks, financial ledger calculations, and MongoDB aggregation pipelines. The Micro-MVP requires a stable, long-term supported runtime and strict static typing to catch financial unit mismatches and contract bugs before runtime.

## Decision
- **Runtime:** Pin **Node.js 24 LTS** as the execution runtime (documented in `.nvmrc` / `package.json` `engines`).
- **Language:** Pin **TypeScript 5** in local `devDependencies` (never relying on a global TypeScript install) with `strict: true` and strict null/unchecked-index safety enabled.
- **No Unpinned Versions:** All dependencies and runtimes use explicit major versions; `"latest"` is forbidden in configuration and documentation.

## Alternatives Considered
1. **Plain JavaScript (Node.js 24 LTS without TypeScript):** Rejected because financial money-unit conversions (decimal SAR ↔ integer minor units), multi-tenant context propagation, and Mongoose/Zod contracts benefit heavily from compile-time type safety.
2. **Node.js 22 LTS:** Viable, but Node.js 24 LTS provides newer V8 performance improvements, modern built-in capabilities, and a longer active LTS window.
3. **Go or Python:** Rejected because Nugttah's production backend stack is Node.js/TypeScript.

## Consequences
- **Positive:** Compile-time guarantees around domain types (e.g., branded minor-unit integers vs decimal boundary values), smooth onboarding for Node.js/TS engineers, and reproducible builds via local TypeScript 5 pinning.
- **Negative / Trade-offs:** Requires a TypeScript execution/build pipeline for development and production (addressed in [A013](./A013-typescript-runner-and-build-tooling.md)).

## Open Questions
None.
