# Implementation Plan: Two-Way Synchronization Between Salesforce CRM and Internal Business Portal

**Branch**: `001-salesforce-portal-sync` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-salesforce-portal-sync/spec.md`

## Summary

Build the bidirectional synchronization service between Salesforce CRM and the Internal Business Portal as an **MVC modular monolith** in **Node.js 20+ / TypeScript (strict mode)** using **Express.js**, **PostgreSQL**, **Drizzle ORM / Drizzle Kit**, and **Zod**. The service receives HMAC-signed Salesforce webhooks, detects field-level changes against persisted `sync_record_states`, enforces idempotency (`(source_system, event_id)`), protects against out-of-order updates via `SystemModstamp`, prevents echo loops via dedicated integration actor (`LastModifiedById`) + diffing, resolves same-field conflicts via deterministic Last-Write-Wins (Salesforce wins exact ties), records immutable audit history, and dispatches durable asynchronous outbound jobs using PostgreSQL `FOR UPDATE SKIP LOCKED` behind a shared `<= 100 req/s` global rate limiter and outage circuit breaker—paired with modified-since reconciliation and a lightweight Mock Salesforce Server tested with the **Node.js built-in test runner**.

## Technical Context

**Language/Version**: Node.js 20+ with TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`)

**Primary Dependencies**: Express.js, Drizzle ORM, `pg` (node-postgres), Drizzle Kit, Zod

**Storage**: PostgreSQL (primary database for sync state, ID mappings, durable outbound queue, audit history, checkpoints, and local/test Portal domain tables)

**Testing**: Node.js built-in test runner (`node --test`, `node:assert/strict`) + local Mock Salesforce Express Server

**Target Platform**: Linux / macOS server runtime (Node.js 20+ HTTP service + in-process background workers)

**Project Type**: Backend web-service modular monolith (MVC layers)

**Performance Goals**: `< 30s` end-to-end sync latency in both directions under moderate workload (`<= 20 edits/sec` sustained, `<= 50 edits/sec` burst); zero missed records across 6-hour outages

**Constraints**: Global `<= 100 req/s` outbound Salesforce API ceiling (including retries, LWW convergence write-backs, and reconciliation queries); zero lost outbound jobs across restarts; zero silent overwrites of unrelated fields

**Scale/Scope**: ~5,000,000 Customer and Contact records; immutable field-level audit history; create, update, and bidirectional soft-delete/archive sync

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-checked after Phase 1 design.*

| Principle / Gate | Pre-Design | Post-Design Status & Evidence |
| ---------------- | ---------- | ----------------------------- |
| **I. Code Quality** | PASS | Single-responsibility modules across `routes/`, `controllers/`, `services/`, `models/`, `integrations/`, `workers/`, `middleware/`; shared field-diff, LWW, and error helpers avoid duplication. |
| **II. Architecture** | PASS | Strict MVC modular monolith; thin controllers delegate all orchestration to services; Salesforce HTTP/mock transport isolated behind `SalesforceClient` interface; zero extra queue/cache infrastructure (PostgreSQL handles durability cleanly). |
| **III. Type Safety** | PASS | TypeScript `strict: true` with `noUncheckedIndexedAccess`; Zod schemas validate env vars, inbound webhooks, and Portal change events at boundaries; explicit `AppError` / integration error hierarchy. |
| **IV. Data Management** | PASS | Drizzle ORM schemas + Drizzle Kit migrations; explicit FKs (`contacts.customer_id -> customers.id`), unique idempotency/mapping constraints, partial indexes for 5M-scale queue/audit performance, and ACID transactions. Raw SQL strictly limited to `FOR UPDATE SKIP LOCKED` job claiming and `SELECT ... FOR UPDATE` state locking. |
| **V. Testing** | PASS | Node.js built-in test runner (`node --test`) covering unit tests (LWW, diffing, loop prevention, rate limiter) and PostgreSQL + Mock Salesforce integration tests for `AC-01`–`AC-12`. |
| **VI. Security** | PASS | HMAC-SHA256 webhook signature verification middleware (constant-time compare), Zod input validation/sanitization, parameterized Drizzle queries, env-based secrets validated at startup, sanitized logs/errors. |
| **VII. Documentation** | PASS | `research.md`, `data-model.md`, `contracts/openapi.yaml`, `contracts/salesforce-integration-contract.md`, and `quickstart.md` produced and aligned with spec. |
| **AI-Assisted Development & DoD** | PASS | Plan artifacts generated for developer review before implementation tasks or code changes; no unauthorized dependencies added. |

## Project Structure

### Documentation (this feature)

```text
specs/001-salesforce-portal-sync/
├── plan.md                                     # This file (/speckit-plan output)
├── research.md                                 # Phase 0 research & trade-off decisions
├── data-model.md                               # Phase 1 PostgreSQL + Drizzle schema design
├── quickstart.md                               # Phase 1 setup & AC validation guide
├── checklists/
│   └── requirements.md                         # Spec quality checklist (16/16 passing)
└── contracts/
    ├── openapi.yaml                            # Sync Service HTTP API contract
    └── salesforce-integration-contract.md      # SalesforceClient & Mock Server contract
```

### Source Code (repository root)

```text
drizzle/                                        # Drizzle Kit generated SQL migrations
src/
├── app.ts                                      # Express app wiring (middleware, routes, error handler)
├── server.ts                                   # Service entrypoint (HTTP server + worker lifecycle + graceful shutdown)
├── config/
│   ├── env.ts                                  # Zod-validated environment configuration
│   └── logger.ts                               # Structured JSON logger (secret-safe)
├── db/
│   ├── client.ts                               # PostgreSQL pool + Drizzle ORM instance
│   └── schema/                                 # Drizzle pgTable definitions & relations
│       ├── enums.ts
│       ├── portal.ts                           # customers, contacts (Portal domain tables)
│       └── sync.ts                             # sync_id_mappings, sync_record_states, sync_inbound_events, sync_outbound_jobs, sync_audit_logs, sync_checkpoints, user_mappings
├── middleware/
│   ├── verify-webhook-signature.ts             # Raw-body HMAC-SHA256 verification
│   ├── validate-request.ts                     # Generic Zod request validator middleware
│   └── error-handler.ts                        # Typed AppError -> HTTP status mapper
├── routes/
│   ├── index.ts                                # Root router mounting v1 + health/metrics
│   ├── health.routes.ts
│   ├── webhook.routes.ts
│   ├── portal-event.routes.ts
│   ├── audit.routes.ts
│   ├── job.routes.ts
│   └── reconciliation.routes.ts
├── controllers/                                # Thin HTTP handlers (no business logic)
│   ├── health.controller.ts
│   ├── webhook.controller.ts
│   ├── portal-event.controller.ts
│   ├── audit.controller.ts
│   ├── job.controller.ts
│   └── reconciliation.controller.ts
├── models/                                     # Drizzle data-access repositories & transaction helpers
│   ├── portal.model.ts
│   ├── id-mapping.model.ts
│   ├── record-state.model.ts                   # Includes justified FOR UPDATE row lock
│   ├── inbound-event.model.ts
│   ├── outbound-job.model.ts                   # Includes justified FOR UPDATE SKIP LOCKED claimer
│   ├── audit-log.model.ts
│   ├── checkpoint.model.ts
│   └── user-mapping.model.ts
├── services/                                   # Core domain & sync orchestration logic
│   ├── field-diff.service.ts                   # Pure field-level diffing & nullability checks
│   ├── conflict-resolution.service.ts          # Pure LWW timestamp + SF tie-breaker logic
│   ├── inbound-sync.service.ts                 # Idempotency, echo check, ordering, LWW, deferred Contact handling
│   ├── outbound-ingest.service.ts              # Portal event ingestion, coalescing/seq ordering, outbox write
│   ├── outbound-dispatch.service.ts            # Job execution, SF ID mapping persistence, error classification
│   ├── reconciliation.service.ts               # Modified-since watermark polling & recovery
│   ├── audit-query.service.ts
│   └── job-admin.service.ts
├── integrations/
│   └── salesforce/
│       ├── salesforce.types.ts                 # SalesforceClient interface & typed errors
│       ├── rate-limiter.ts                     # Global <=100 req/s token-bucket/sliding-window limiter
│       ├── circuit-breaker.ts                  # Outage detection & bounded recovery probing
│       └── salesforce-http.client.ts           # Official/Mock HTTP adapter wrapped with RateLimiter
├── workers/
│   ├── outbound.worker.ts                      # Polling/notify loop with SKIP LOCKED, lease recovery & shutdown drain
│   ├── deferred-inbound.worker.ts              # Retries deferred Contact webhooks awaiting parent Customer
│   └── reconciliation.worker.ts                # Periodic + post-outage modified-since reconciliation scheduler
├── shared/
│   ├── errors.ts                               # Typed domain error hierarchy
│   └── schemas.ts                              # Shared Zod payload schemas & TypeScript DTO types
└── mock-salesforce/                            # Lightweight Mock Salesforce Express server for local dev & tests
    ├── server.ts
    └── store.ts

tests/
├── unit/                                       # Pure unit tests (LWW, diffing, echo filter, rate limiter, circuit breaker)
├── integration/                                # PostgreSQL + Express + Mock Salesforce end-to-end tests (AC-01..AC-12)
└── helpers/                                    # Test DB reset & Mock Salesforce harness helpers
```

**Structure Decision**: Selected a **single-project MVC modular monolith** (`src/`) matching all requested layers (`models`, `controllers`, `services`, `routes`, `integrations`, `workers`, `middleware`) plus `mock-salesforce/` for local development and automated `node --test` integration verification.

## Complexity Tracking

No Constitution violations exist. The two targeted uses of raw SQL (via Drizzle's parameterized `sql` template) are explicitly justified below per the Database and ORM Requirements:

| Mechanism | Why Needed | Simpler Alternative Rejected Because |
| --------- | ---------- | ------------------------------------ |
| `FOR UPDATE SKIP LOCKED` subquery in `outbound-job.model.ts` | Atomically claim eligible outbound jobs across worker loops without blocking or double-processing while recovering expired worker leases after restarts | Plain Drizzle `select` + `update` suffers from race conditions or table-lock contention; adding Redis/BullMQ violates Constitution Principle II simplicity |
| `SELECT ... FOR UPDATE` on `sync_record_states` in `record-state.model.ts` | Serialize concurrent inbound webhook and outbound Portal updates touching the exact same Customer/Contact row during LWW field evaluation | Optimistic retry loops without row locks fail repeatedly under burst concurrent edits to the same record |
