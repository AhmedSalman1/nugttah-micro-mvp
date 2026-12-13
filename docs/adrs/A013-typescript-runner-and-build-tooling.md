# A013: TypeScript Dev Runner & Build Tooling

- **Status:** Accepted
- **Related ADRs:** [A001](./A001-runtime-and-language.md)

## Context
[A001](./A001-runtime-and-language.md) pins Node.js 24 LTS and TypeScript 5 (strict mode in local `devDependencies`). We need a clean, fast workflow for local development (watch mode for both API and Worker processes), type-checking, and production compilation.

## Decision
- **Local Development Runner:** Use **`tsx` 4** (`tsx watch`) for fast local execution and hot restarts of the API server, background worker, and CLI seed/reconciliation scripts.
- **Type-Checking & Production Build:** Use the official **`tsc` (TypeScript 5)** compiler (`tsc --noEmit` for CI/typecheck and `tsc` to emit clean source-mapped JavaScript into `dist/` for production execution via `node dist/...`).

## Alternatives Considered
1. **Node.js 24 Native Type Stripping (`node --watch src/server.ts`) + `tsc --noEmit`:** Zero extra dev runner dependency, but restricts certain TypeScript syntax (e.g., enums/parameter properties) and requires careful `.ts` import extensions.
2. **`tsup` 8 (esbuild bundler) for build + `tsx` 4 for dev:** Very fast bundled output, but bundling backend Node/Mongoose apps can occasionally complicate stack traces and native/dynamic imports.

## Consequences
- **Positive:** Instant dev feedback with `tsx` 4, full strict TypeScript 5 verification via `tsc`, and clean unbundled `dist/` output with accurate stack traces.
- **Negative / Trade-offs:** `tsx` does not run type-checking during watch mode, so `npm run typecheck` (`tsc --noEmit`) must be part of verification and CI.

## Open Questions
None — all open questions resolved (`A013-Q1`: `tsx` 4 for dev + `tsc` TypeScript 5 for type-checking and build).
