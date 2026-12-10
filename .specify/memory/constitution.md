<!--
Sync Impact Report
- Version change: template (unversioned) → 1.0.0
- Modified principles:
  - Template Principle 1 → I. Code Quality
  - Template Principle 2 → II. Architecture
  - Template Principle 3 → III. Type Safety
  - Template Principle 4 → IV. Data Management
  - Template Principle 5 → V. Testing
- Added principles / sections:
  - VI. Security (Core Principles)
  - VII. Documentation (Core Principles)
  - AI-Assisted Development (Section 2)
  - Definition of Done (Section 3)
  - Governance rules and version metadata (1.0.0, 2026-12-10)
- Removed sections: None
- Follow-up TODOs: None
-->

# Two-Way Sync Constitution

## Core Principles

### I. Code Quality

All project code MUST be clean, readable, and maintainable. Implementations MUST adhere to
established language and framework best practices, follow separation of concerns and
single-responsibility principles, and eliminate code duplication and unnecessary complexity.
Simple, direct solutions MUST be preferred over premature or unnecessary abstractions so the
codebase remains straightforward to reason about and evolve.

### II. Architecture

The system MUST use a modular, maintainable architecture that keeps business logic strictly
separate from infrastructure and presentation layers. Components MUST be designed so they are
independently testable in isolation from external frameworks or transport concerns. Additional
technologies, services, or infrastructure components MUST NOT be introduced unless clearly
justified by concrete requirements.

### III. Type Safety

Strong typing MUST be used wherever supported by the language and tooling. Unnecessary use of
`any` or equivalent unsafe escape-hatch types MUST be avoided. All external inputs MUST be
validated at system boundaries, and errors MUST be handled explicitly and consistently rather
than silently swallowed or left untyped.

### IV. Data Management

Data integrity and consistency MUST be preserved across all operations. Persistence layers MUST
use appropriate database constraints and transactions to protect invariants, follow secure
database access practices, and ensure all data mutations remain predictable and traceable.

### V. Testing

Automated tests MUST be written for important business logic and application behavior, covering
success cases, failure cases, and edge cases. Relevant test suites MUST be executed and verified
before any task is considered complete. Failing tests MUST NOT be ignored, skipped, or
bypassed.

### VI. Security

All code MUST follow secure coding practices. Secrets and sensitive information MUST NEVER be
hardcoded, logged, or exposed; environment variables MUST be used for configuration and secrets.
All external inputs MUST be validated and sanitized prior to processing.

### VII. Documentation

Important architectural decisions and their trade-offs MUST be documented. Setup instructions
and technical documentation MUST be kept up to date as the system evolves. Code MUST be written
clearly enough to be self-explanatory without relying on excessive inline comments.

## AI-Assisted Development

AI tooling operates as a development assistant, mentor, and code reviewer under direct
developer oversight:

- Technical decisions and their trade-offs MUST be explained clearly before adoption.
- AI assistants MUST NOT implement features or modify files without explicit developer approval.
- Dependencies or architectural complexity MUST NOT be introduced without explicit justification.
- The developer retains final responsibility for reviewing and approving all implementation
  decisions.

## Definition of Done

A task is complete only when all of the following gates are satisfied:

- All functional and non-functional requirements are satisfied.
- The implementation conforms to the agreed architecture and core principles.
- Relevant tests exist and pass without skipped or ignored failures.
- Errors and edge cases are handled explicitly.
- Documentation is updated when changes affect setup, architecture, or behavior.
- The developer has reviewed and approved the changes.

## Governance

This constitution supersedes all conflicting ad-hoc practices in the repository. Amendments
require documented rationale, explicit developer approval, a semantic version bump, and an
updated `Last Amended` date.

Versioning follows semantic versioning (`MAJOR.MINOR.PATCH`):
- `MAJOR`: Backward-incompatible governance changes, principle removals, or redefinitions.
- `MINOR`: New principles or sections added, or materially expanded normative guidance.
- `PATCH`: Clarifications, wording improvements, typo fixes, or non-semantic refinements.

All specifications, implementation plans, task breakdowns, and code reviews MUST verify
compliance with this constitution. Any deviation or added complexity MUST be justified in
writing and approved by the developer.

**Version**: 1.0.0 | **Ratified**: 2026-12-10 | **Last Amended**: 2026-12-10
