# A002: HTTP Framework, Validation & Response Envelope (Express 5 + Zod 4)

- **Status:** Accepted
- **Related PRDs:** [P001](../prds/P001-merchant-isolation-and-currency.md), [P002](../prds/P002-menu-sync.md), [P003](../prds/P003-order-sync-and-loyalty-earn.md), [P004](../prds/P004-reward-redemption-and-wallet-hold.md)

## Context
The API must expose clean POS webhook endpoints and Partner analytics endpoints with bilingual `{ en, ar }` responses, strict input validation, and exact status codes matching Nugttah POS Integration Guide v2.1 (`200`, `400`, `401`, `404`, `409`, `429`), while keeping business logic decoupled from HTTP transport concerns.

## Decision
- **HTTP Framework:** Use **Express 5** (native async error propagation without wrapper boilerplate).
- **Schema Validation:** Use **Zod 4** for validating request bodies, route params, query strings, and headers, deriving TypeScript DTO types directly from Zod schemas (`z.infer`) to avoid schema/type drift.
- **Transport/Domain Decoupling:** Express routes and controllers only parse/validate input, invoke framework-agnostic domain services, and serialize domain outputs. Domain services never import `express` request/response objects.
- **Unified Bilingual Envelope:** All responses use Nugttah's standard envelope:
  - `{ statusCode, message: { en, ar }, data }`
- **Standardized Status Codes (per POS Guide v2.1):**
  - `200` — Success (including `menu-push`, `order-create` / `reward-check` / `reward-redeem` per POS contract)
  - `400` — Validation or malformed payload error
  - `401` — Missing, invalid, or revoked authentication token
  - `404` — Resource not found (including intentionally vague voucher rejection on `reward-check` / `reward-redeem`)
  - `409` — Duplicate conflict (e.g., duplicate `externalOrderId` on `order-create`)
  - `429` — Rate limit exceeded (e.g., per-voucher check/redeem limits or merchant throttling)

## Alternatives Considered
1. **Hapi.js + Joi:** Used in Nugttah's legacy core, but Express 5 + Zod 4 was explicitly chosen for this Micro-MVP to give first-class TypeScript type inference (`z.infer`) and a lighter, modern middleware pipeline.
2. **Fastify + TypeBox:** Fast, but Express 5 + Zod 4 is simpler, widely understood, and keeps the focus on domain and MongoDB engineering rather than framework ceremony.

## Consequences
- **Positive:** Single source of truth for runtime validation and static types; native async error handling in Express 5 eliminates silent unhandled rejections; domain services remain trivially unit-testable without HTTP mocks.
- **Negative / Trade-offs:** Express 5 does not bundle built-in OpenAPI generation or rate limiting out of the box, so middleware must be composed explicitly.

## Open Questions
None.
