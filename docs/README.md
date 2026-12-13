# Nugttah Micro-MVP — Documentation Hub

Top-level index for all product specifications, architecture decisions, engineering blueprints, and task history for the **Nugttah Micro-MVP**.

---

## Documentation Structure

| Folder / File | Purpose | Current Status |
| :--- | :--- | :--- |
| [prds/README.md](./prds/README.md) | Product Requirements Documents (`P001`–`P006`) — business rules & acceptance criteria *(single source of truth)* | `Approved` (0 open questions) |
| [adrs/README.md](./adrs/README.md) | Architecture Decision Records (`A001`–`A014`) — technical decisions & trade-offs *(single source of truth)* | `Accepted` (0 open questions) |
| [engineering/architecture.md](./engineering/architecture.md) | C4 diagrams (L1–L3), Modular Monolith & layer rules, auth boundaries, and worker responsibilities | `Approved` (0 open questions) |
| [engineering/database.md](./engineering/database.md) | MongoDB 8 ERD, embedding vs. referencing decisions, ESR indexing strategy, and ACID transaction boundaries | `Approved` (0 open questions) |
| `engineering/tasks/` | Sequential engineering task folders (`T001`, `T002`, ...) created per feature/milestone | Active (starts at `T001`) |

> **Baseline Readiness:** All baseline PRDs (`P001`–`P006`) are **Approved**, all ADRs (`A001`–`A014`) are **Accepted**, and both `architecture.md` and `database.md` are **Approved** with **zero open questions**.

---

## Spec-Driven Engineering Rules

1. **No Spec, No Code:** Nothing is implemented until the governing PRDs are `Approved`, governing ADRs are `Accepted`, and the task's `task.md` has zero unresolved `## Open Questions`.
2. **Immutable ADR Numbering:** ADRs keep their ID (`A00X`) forever. When a technical decision changes, create a new ADR (`A0XX`) that explicitly supersedes the previous one—never overwrite or delete historical ADRs, and never promote an ADR from `Draft` to `Accepted` without explicit user approval.
3. **Single Source of Truth:** Individual PRD and ADR indexes live exclusively in [prds/README.md](./prds/README.md) and [adrs/README.md](./adrs/README.md).

---

## Task Workflow & Project Skills

Every engineering task runs through a 4-stage lifecycle powered by project skills in `.agents/skills/`:

| Stage | Skill | Skill Definition | Artifact Produced |
| :--- | :--- | :--- | :--- |
| 1. Plan | `/plan-new-task` | [.agents/skills/plan-new-task/SKILL.md](../.agents/skills/plan-new-task/SKILL.md) | `docs/engineering/tasks/T00X/task.md` |
| 2. Implement | `/implement-task` | [.agents/skills/implement-task/SKILL.md](../.agents/skills/implement-task/SKILL.md) | `docs/engineering/tasks/T00X/implementation.md` |
| 3. Review | `/code-review-task` | [.agents/skills/code-review-task/SKILL.md](../.agents/skills/code-review-task/SKILL.md) | `docs/engineering/tasks/T00X/review.md` |
| 4. Finalize | `/finalize-task` | [.agents/skills/finalize-task/SKILL.md](../.agents/skills/finalize-task/SKILL.md) | GitHub PR → Green CI → Approved Squash Merge |

### Per-Task Folder Layout

```text
docs/engineering/tasks/
└── T00X/
    ├── task.md             # Approved plan, API contract, acceptance criteria, 0 open questions
    ├── implementation.md   # Files changed, lint/typecheck/test results, live HTTP verification
    └── review.md           # Line-by-line review findings (Blocking / Minor / Nit) & resolutions
```
