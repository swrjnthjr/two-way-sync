---

description: "Dependency-ordered implementation tasks for Salesforce CRM and Internal Business Portal two-way sync"
---

# Tasks: Two-Way Synchronization Between Salesforce CRM and Internal Business Portal

**Input**: Design documents from `/specs/001-salesforce-portal-sync/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/openapi.yaml](./contracts/openapi.yaml), [contracts/salesforce-integration-contract.md](./contracts/salesforce-integration-contract.md), [quickstart.md](./quickstart.md)

**Tests**: Automated unit and integration tests using the **Node.js built-in test runner (`node --test`)** are included per Constitution Principle V (`V. Testing`) and Acceptance Criteria `AC-01`–`AC-12`.

**Organization**: Tasks are grouped by user story (`US1`–`US5`) in priority order so each phase delivers an independently testable increment.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Maps task to its User Story (`US1`, `US2`, `US3`, `US4`, `US5`)
- Every task includes exact file path(s) and, where implementing schema/validation rules, explicit citations to [data-model.md](./data-model.md) `Entity.field` definitions.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Initialize the Node.js 20+ strict TypeScript project, dependencies, Drizzle Kit configuration, and test/build scripts.

- [X] T001 Initialize `package.json` with Node.js 20+ scripts (`dev`, `dev:mock-salesforce`, `build`, `typecheck`, `test`, `db:generate`, `db:migrate`) and dependencies (`express`, `drizzle-orm`, `pg`, `zod`, `typescript`, `tsx`, `drizzle-kit`, `@types/express`, `@types/pg`, `@types/node`) in `package.json`
- [X] T002 [P] Configure strict TypeScript compiler options (`strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitAny: true`) in `tsconfig.json`
- [X] T003 [P] Configure Drizzle Kit schema path and migration output directory (`drizzle/`) in `drizzle.config.ts`
- [X] T004 [P] Create environment variable template (`.env.example`) and repository ignore rules in `.gitignore` and `.env.example`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core database schemas, migrations, middleware, shared validation/error utilities, Express app wiring, and Mock Salesforce test harness required before any user story begins.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T005 Implement Zod-validated environment configuration loader in `src/config/env.ts`
- [X] T006 [P] Implement secret-safe structured JSON logger in `src/config/logger.ts`
- [X] T007 [P] Implement typed domain and integration error hierarchy (`AppError`, `ValidationError`, `AuthenticationError`, `NotFoundError`, `RateLimitError`, `TransientIntegrationError`, `PermanentValidationError`) in `src/shared/errors.ts`
- [X] T008 Define PostgreSQL enums (`entity_type`, `source_system`, `inbound_event_status`, `outbound_job_status`, `outbound_operation`, `audit_outcome`) per `data-model.md` Section 1 in `src/db/schema/enums.ts`
- [X] T009 [P] Define Portal domain Drizzle schemas for `customers` (`customers.id`, `customers.name`, `customers.status`, `customers.owner_id`, `customers.is_deleted`, `customers.version`, `customers.created_at`, `customers.updated_at`) and `contacts` (`contacts.id`, `contacts.customer_id`, `contacts.full_name`, `contacts.phone`, `contacts.email`, `contacts.city`, `contacts.owner_id`, `contacts.is_deleted`, `contacts.version`, `contacts.created_at`, `contacts.updated_at`, `idx_contacts_customer_id`) citing `data-model.md` Section 2 in `src/db/schema/portal.ts`
- [X] T010 [P] Define Sync service Drizzle schemas for `user_mappings` (`user_mappings.id`, `user_mappings.portal_user_id`, `user_mappings.salesforce_user_id`, `user_mappings.display_name`, `user_mappings.created_at`), `sync_id_mappings` (`sync_id_mappings.id`, `sync_id_mappings.entity_type`, `sync_id_mappings.portal_id`, `sync_id_mappings.salesforce_id`, `sync_id_mappings.created_at`, `sync_id_mappings.updated_at`), `sync_record_states` (`sync_record_states.id`, `sync_record_states.entity_type`, `sync_record_states.portal_id`, `sync_record_states.salesforce_id`, `sync_record_states.field_states`, `sync_record_states.last_sf_modstamp`, `sync_record_states.last_portal_seq`, `sync_record_states.updated_at`), `sync_inbound_events` (`sync_inbound_events.id`, `sync_inbound_events.source_system`, `sync_inbound_events.event_id`, `sync_inbound_events.entity_type`, `sync_inbound_events.salesforce_id`, `sync_inbound_events.source_modstamp`, `sync_inbound_events.modified_by_id`, `sync_inbound_events.payload`, `sync_inbound_events.status`, `sync_inbound_events.attempt_count`, `sync_inbound_events.next_retry_at`, `sync_inbound_events.error_message`, `sync_inbound_events.received_at`, `sync_inbound_events.processed_at`), `sync_outbound_jobs` (`sync_outbound_jobs.id`, `sync_outbound_jobs.entity_type`, `sync_outbound_jobs.portal_id`, `sync_outbound_jobs.salesforce_id`, `sync_outbound_jobs.operation`, `sync_outbound_jobs.changed_fields`, `sync_outbound_jobs.portal_seq`, `sync_outbound_jobs.correlation_id`, `sync_outbound_jobs.status`, `sync_outbound_jobs.priority`, `sync_outbound_jobs.attempt_count`, `sync_outbound_jobs.max_attempts`, `sync_outbound_jobs.next_attempt_at`, `sync_outbound_jobs.locked_until`, `sync_outbound_jobs.locked_by`, `sync_outbound_jobs.last_error_code`, `sync_outbound_jobs.last_error_message`, `sync_outbound_jobs.created_at`, `sync_outbound_jobs.updated_at`), `sync_audit_logs` (`sync_audit_logs.id`, `sync_audit_logs.entity_type`, `sync_audit_logs.portal_id`, `sync_audit_logs.salesforce_id`, `sync_audit_logs.field_name`, `sync_audit_logs.old_value`, `sync_audit_logs.new_value`, `sync_audit_logs.outcome`, `sync_audit_logs.actor`, `sync_audit_logs.source_system`, `sync_audit_logs.change_timestamp`, `sync_audit_logs.event_id`, `sync_audit_logs.correlation_id`, `sync_audit_logs.recorded_at`), and `sync_checkpoints` (`sync_checkpoints.entity_type`, `sync_checkpoints.last_reconciled_modstamp`, `sync_checkpoints.last_run_at`, `sync_checkpoints.last_run_status`, `sync_checkpoints.records_scanned`, `sync_checkpoints.updated_at`) with all unique and partial indexes citing `data-model.md` Section 3 in `src/db/schema/sync.ts`
- [X] T011 Export Drizzle schema barrel (`src/db/schema/index.ts`), initialize `pg.Pool` + Drizzle client in `src/db/client.ts`, and generate initial Drizzle Kit SQL migration in `drizzle/`
- [X] T012 [P] Define shared Zod schemas and DTO types (`SalesforceWebhookPayload`, `PortalChangeEvent`, `CustomerFields`, `ContactFields`) aligned with `contracts/openapi.yaml` and `data-model.md` Entity constraints (`customers.name`, `customers.status`, `customers.owner_id`, `customers.is_deleted`, `contacts.full_name`, `contacts.phone`, `contacts.email`, `contacts.city`, `contacts.owner_id`, `contacts.customer_id`, `contacts.is_deleted`) in `src/shared/schemas.ts`
- [X] T013 [P] Implement raw-body HMAC-SHA256 webhook signature verification middleware (`X-Salesforce-Signature`) in `src/middleware/verify-webhook-signature.ts` and internal API key auth middleware in `src/middleware/verify-internal-auth.ts`
- [X] T014 [P] Implement generic Zod validation middleware (`src/middleware/validate-request.ts`) and centralized Express error-handler middleware (`src/middleware/error-handler.ts`)
- [X] T015 [P] Define `SalesforceClient` interface, DTOs, and error mapping contract per `contracts/salesforce-integration-contract.md` in `src/integrations/salesforce/salesforce.types.ts`
- [X] T016 Implement `SalesforceHttpClient` adapter (`createCustomer`, `updateCustomer`, `createContact`, `updateContact`, `getCustomer`, `getContact`, `queryModifiedSince`) using `SALESFORCE_INTEGRATION_USER_ID` in `src/integrations/salesforce/salesforce-http.client.ts`
- [X] T017 [P] Build lightweight Mock Salesforce Express store (`src/mock-salesforce/store.ts`) and server (`src/mock-salesforce/server.ts`) implementing `/mock-salesforce/sobjects/Account`, `/mock-salesforce/sobjects/Contact`, `/mock-salesforce/query/modified-since`, fault injection, webhook emission, and per-second metrics per `contracts/salesforce-integration-contract.md`
- [X] T018 Build base Express app (`src/app.ts`), root router (`src/routes/index.ts`), server lifecycle entrypoint (`src/server.ts`), and PostgreSQL + Mock Salesforce test harness helpers (`tests/helpers/test-harness.ts`)

**Checkpoint**: Database migrations run cleanly, Express app + middleware boot, and Mock Salesforce Server is runnable for tests.

---

## Phase 3: User Story 1 - Bidirectional Customer and Contact Synchronization (Priority: P1) 🎯 MVP

**Goal**: Synchronize Customer and Contact creates, updates, and soft-deletes (`is_deleted`) bidirectionally within 30 seconds while enforcing ID mapping, user mapping, Customer-before-Contact referential integrity, and non-blocking Portal ingestion.

**Independent Test**: Send signed Salesforce webhooks creating/updating/soft-deleting a Customer and Contact and verify Portal PostgreSQL tables + `sync_id_mappings` update cleanly; submit Portal change events (`POST /api/v1/portal/events`) and verify immediate `202 Accepted` response and asynchronous propagation to Mock Salesforce within 30 seconds (`AC-01`, `AC-02`, `AC-12`).

### Tests for User Story 1

- [X] T019 [P] [US1] Write integration test for inbound Salesforce webhook validation, Customer/Contact creation/update/soft-delete, and ID mapping (`AC-01`) in `tests/integration/us1-inbound-sync.test.ts`
- [X] T020 [P] [US1] Write integration test for non-blocking Portal event ingestion (`202 Accepted`), asynchronous outbound sync to Mock Salesforce, and Contact-Customer referential integrity (`AC-02`, `AC-12`) in `tests/integration/us1-outbound-sync.test.ts`

### Implementation for User Story 1

- [X] T021 [P] [US1] Implement Portal Customer and Contact repository (`findById`, `upsertCustomer`, `upsertContact`) using Drizzle ORM citing `data-model.md` `customers.*` and `contacts.*` constraints in `src/models/portal.model.ts`
- [X] T022 [P] [US1] Implement `IdMappingModel` (`findByPortalId`, `findBySalesforceId`, `upsertMapping`) citing `data-model.md` `sync_id_mappings.entity_type`, `sync_id_mappings.portal_id`, and `sync_id_mappings.salesforce_id` in `src/models/id-mapping.model.ts`
- [X] T023 [P] [US1] Implement `UserMappingModel` (`findByPortalUserId`, `findBySalesforceUserId`) citing `data-model.md` `user_mappings.portal_user_id` and `user_mappings.salesforce_user_id` in `src/models/user-mapping.model.ts`
- [X] T024 [P] [US1] Implement base `RecordStateModel` (`findForUpdate`, `upsertRecordState`) citing `data-model.md` `sync_record_states.entity_type`, `sync_record_states.portal_id`, `sync_record_states.salesforce_id`, and `sync_record_states.field_states` in `src/models/record-state.model.ts`
- [X] T025 [P] [US1] Implement base `OutboundJobModel` (`enqueueJob`, `markCompleted`) citing `data-model.md` `sync_outbound_jobs.entity_type`, `sync_outbound_jobs.portal_id`, `sync_outbound_jobs.operation`, `sync_outbound_jobs.changed_fields`, `sync_outbound_jobs.portal_seq`, `sync_outbound_jobs.correlation_id`, and `sync_outbound_jobs.status` in `src/models/outbound-job.model.ts`
- [X] T026 [US1] Implement core `InboundSyncService` handling Customer/Contact creates, updates, soft-deletes (`is_deleted`), owner resolution, and Contact parent-Customer deferral/on-demand lookup (`FR-001`, `FR-003`, `FR-004`) in `src/services/inbound-sync.service.ts`
- [X] T027 [US1] Implement `OutboundIngestService` validating Portal changes and durably persisting outbox jobs in a PostgreSQL transaction (`FR-002`, `FR-003`, `FR-004`) in `src/services/outbound-ingest.service.ts`
- [X] T028 [US1] Implement `OutboundDispatchService` executing creates/updates/soft-deletes against `SalesforceClient` and recording returned `salesforce_id` mappings in `src/services/outbound-dispatch.service.ts`
- [X] T029 [US1] Implement basic `OutboundWorker` polling loop (`src/workers/outbound.worker.ts`) and wire into `src/server.ts`
- [X] T030 [P] [US1] Implement thin `WebhookController` (`src/controllers/webhook.controller.ts`) and `webhook.routes.ts` (`POST /api/v1/webhooks/salesforce`) per `contracts/openapi.yaml`
- [X] T031 [P] [US1] Implement thin `PortalEventController` (`src/controllers/portal-event.controller.ts`) and `portal-event.routes.ts` (`POST /api/v1/portal/events`) per `contracts/openapi.yaml`, mounting both routers in `src/routes/index.ts`

**Checkpoint**: User Story 1 MVP works end-to-end—Customers and Contacts sync in both directions with ID mapping and Customer-before-Contact integrity.

---

## Phase 4: User Story 2 - Field-Level Merging and Deterministic Conflict Resolution (Priority: P1)

**Goal**: Track changes at individual field granularity so unrelated field edits survive, and resolve concurrent same-field conflicts deterministically using Last-Write-Wins (source modification timestamp, Salesforce wins exact ties) with convergence write-backs (`AC-03`, `AC-04`).

**Independent Test**: Update `Customer.name` in Mock Salesforce and `Customer.status` in Portal concurrently and verify both persist in both systems; update `Customer.status` concurrently in both systems and verify LWW convergence onto the winning value in both systems (`AC-03`, `AC-04`).

### Tests for User Story 2

- [X] T032 [P] [US2] Write unit tests for field-level diffing (full snapshot vs. omitted fields vs. explicit `null` clearing on `contacts.phone`, `contacts.email`, `contacts.city`) in `tests/unit/field-diff.service.test.ts`
- [X] T033 [P] [US2] Write unit tests for LWW conflict resolution (Portal newer, Salesforce newer, exact timestamp tie -> Salesforce wins) in `tests/unit/conflict-resolution.service.test.ts`
- [X] T034 [US2] Write integration test for concurrent different-field survival (`AC-03`) and same-field LWW convergence (`AC-04`) across PostgreSQL and Mock Salesforce in `tests/integration/us2-concurrency-conflicts.test.ts`

### Implementation for User Story 2

- [X] T035 [P] [US2] Implement `FieldDiffService` comparing incoming record snapshots/partial payloads against `sync_record_states.field_states` (ignoring omitted keys, preserving explicit `null` clears on nullable fields) citing `data-model.md` `sync_record_states.field_states` in `src/services/field-diff.service.ts`
- [X] T036 [P] [US2] Implement `ConflictResolutionService` evaluating LWW by source timestamp with Salesforce tie-breaker (`FR-006`) in `src/services/conflict-resolution.service.ts`
- [X] T037 [US2] Add justified `SELECT ... FOR UPDATE` row locking on `sync_record_states` in `src/models/record-state.model.ts` to serialize concurrent inbound/outbound state transitions
- [X] T038 [US2] Integrate `FieldDiffService`, `ConflictResolutionService`, and `convergence_writeback` outbound job enqueuing (citing `data-model.md` `sync_outbound_jobs.operation` and `sync_outbound_jobs.priority`) into `src/services/inbound-sync.service.ts` and `src/services/outbound-ingest.service.ts`

**Checkpoint**: Different-field concurrent edits merge cleanly and same-field conflicts converge deterministically across both systems.

---

## Phase 5: User Story 3 - Idempotent, Ordered, and Loop-Free Event Processing (Priority: P2)

**Goal**: Guarantee duplicate webhooks cause zero duplicate mutations (`FR-008`), older out-of-order events never overwrite newer accepted field values (`FR-009`), sync-originated echoes (`LastModifiedById`) never loop (`FR-010`), and deferred Contacts retry once their parent Customer arrives (`AC-05`, `AC-06`, `AC-07`).

**Independent Test**: Deliver duplicate `eventId` payloads, deliver an older `systemModstamp` after a newer update, and deliver an echo webhook stamped with `SALESFORCE_INTEGRATION_USER_ID`—confirming `duplicate`, `ignored_stale`, and `ignored_echo` outcomes with zero loops (`AC-05`, `AC-06`, `AC-07`).

### Tests for User Story 3

- [X] T039 [P] [US3] Write unit tests for echo suppression (`LastModifiedById` + field diff) and per-field `SystemModstamp` out-of-order rejection in `tests/unit/inbound-guards.test.ts`
- [X] T040 [US3] Write integration tests covering duplicate webhooks (`AC-05`), out-of-order mixed-field arrivals (`AC-06`), echo loop suppression (`AC-07`), and deferred Contact retry after parent Customer arrival in `tests/integration/us3-idempotency-ordering-loops.test.ts`

### Implementation for User Story 3

- [X] T041 [P] [US3] Implement `InboundEventModel` (`tryRecordEvent`, `markStatus`, `claimDeferredEvents`) with unique `(source_system, event_id)` enforcement citing `data-model.md` `sync_inbound_events.source_system`, `sync_inbound_events.event_id`, `sync_inbound_events.source_modstamp`, `sync_inbound_events.modified_by_id`, `sync_inbound_events.status`, `sync_inbound_events.attempt_count`, and `sync_inbound_events.next_retry_at` in `src/models/inbound-event.model.ts`
- [X] T042 [US3] Enforce transactional idempotency (`FR-008`), per-field `SystemModstamp` freshness checks (`FR-009` citing `data-model.md` `sync_record_states.last_sf_modstamp`), and `LastModifiedById` + field-diff echo suppression (`FR-010`) in `src/services/inbound-sync.service.ts`
- [X] T043 [US3] Enforce monotonic `portal_seq` ordering (`FR-002` citing `data-model.md` `sync_record_states.last_portal_seq` and `sync_outbound_jobs.portal_seq`) in `src/services/outbound-ingest.service.ts`
- [X] T044 [US3] Implement `DeferredInboundWorker` retrying `deferred` Contact webhooks when parent Customers arrive (`src/workers/deferred-inbound.worker.ts`) and register lifecycle in `src/server.ts`

**Checkpoint**: Duplicates, stale webhooks, echo loops, and out-of-order Customer/Contact arrivals are all handled safely.

---

## Phase 6: User Story 4 - Immutable Field-Level Audit History (Priority: P2)

**Goal**: Record an immutable append-only audit trail for every accepted field transition and superseded LWW conflict value, and expose an API endpoint to trace how any field reached its current value (`FR-007`, `AC-08`).

**Independent Test**: Apply inbound, outbound, and conflicting updates to a Customer and Contact, then query `GET /api/v1/audit/:entityType/:portalId` and verify every accepted and superseded field value, actor, source system, timestamp, and correlation/event ID is present (`AC-08`).

### Tests for User Story 4

- [X] T045 [P] [US4] Write integration test verifying immutable audit trail recording across inbound updates, outbound updates, and LWW conflicts (`AC-08`) and `GET /api/v1/audit/:entityType/:portalId` contract compliance in `tests/integration/us4-audit-history.test.ts`

### Implementation for User Story 4

- [X] T046 [P] [US4] Implement append-only `AuditLogModel` (`appendEntries`, `findByEntity`) citing `data-model.md` `sync_audit_logs.entity_type`, `sync_audit_logs.portal_id`, `sync_audit_logs.salesforce_id`, `sync_audit_logs.field_name`, `sync_audit_logs.old_value`, `sync_audit_logs.new_value`, `sync_audit_logs.outcome`, `sync_audit_logs.actor`, `sync_audit_logs.source_system`, `sync_audit_logs.change_timestamp`, `sync_audit_logs.event_id`, `sync_audit_logs.correlation_id`, and `sync_audit_logs.recorded_at` in `src/models/audit-log.model.ts`
- [X] T047 [US4] Integrate atomic `AuditLogModel.appendEntries` calls into inbound acceptance/conflict flows (`src/services/inbound-sync.service.ts`) and outbound ingestion (`src/services/outbound-ingest.service.ts`)
- [X] T048 [P] [US4] Implement `AuditQueryService` (`src/services/audit-query.service.ts`), `AuditController` (`src/controllers/audit.controller.ts`), and `audit.routes.ts` (`GET /api/v1/audit/:entityType/:portalId`) per `contracts/openapi.yaml`, mounting in `src/routes/index.ts`

**Checkpoint**: Every field mutation and conflict outcome has a complete, queryable immutable audit log.

---

## Phase 7: User Story 5 - Durable Outbound Synchronization, Rate Limiting, and Outage Recovery (Priority: P3)

**Goal**: Survive application restarts (`AC-09`) and Salesforce outages up to 6 hours (`AC-10`), enforce a strict global `<= 100 req/s` Salesforce API ceiling across all workers, retries, and reconciliation (`AC-11`), surface/replay dead-letter jobs (`FR-012`), and recover missed inbound webhooks via modified-since reconciliation (`FR-015`).

**Independent Test**: Simulate a `503` Salesforce outage while enqueueing Portal updates, restart the worker/service process, disable outage mode, inject `429`/`400` responses and suppressed webhooks, and verify zero lost jobs, dead-letter visibility/replay, modified-since recovery, and Mock Salesforce `<= 100 req/s` metrics (`AC-09`, `AC-10`, `AC-11`).

### Tests for User Story 5

- [X] T049 [P] [US5] Write unit tests for `GlobalRateLimiter` (`<= 100 req/s` under concurrent callers & retries) and `CircuitBreaker` (`OPEN`/`HALF_OPEN`/`CLOSED` transitions) in `tests/unit/rate-limiter-circuit-breaker.test.ts`
- [X] T050 [P] [US5] Write integration tests for restart durability (`AC-09`), outage recovery (`AC-10`), `<= 100 req/s` compliance under burst + retries (`AC-11`), dead-letter isolation/replay, and modified-since reconciliation in `tests/integration/us5-resilience-ratelimit-reconcile.test.ts`

### Implementation for User Story 5

- [X] T051 [P] [US5] Implement shared `GlobalRateLimiter` enforcing `SALESFORCE_RATE_LIMIT_RPS` (`<= 100 req/s` across outbound writes, retries, parent lookups, convergence, and reconciliation) in `src/integrations/salesforce/rate-limiter.ts`
- [X] T052 [P] [US5] Implement `CircuitBreaker` for outage detection and bounded recovery probing (`src/integrations/salesforce/circuit-breaker.ts`) and wrap `SalesforceHttpClient` in `src/integrations/salesforce/salesforce-http.client.ts`
- [X] T053 [US5] Implement atomic `FOR UPDATE SKIP LOCKED` batch job claiming, expired-lease recovery (`locked_until`), pending-job field coalescing, exponential backoff (`retry_scheduled`), and permanent failure isolation (`dead_letter`) citing `data-model.md` `sync_outbound_jobs.attempt_count`, `sync_outbound_jobs.max_attempts`, `sync_outbound_jobs.next_attempt_at`, `sync_outbound_jobs.locked_until`, `sync_outbound_jobs.locked_by`, `sync_outbound_jobs.last_error_code`, and `sync_outbound_jobs.last_error_message` in `src/models/outbound-job.model.ts`
- [X] T054 [US5] Upgrade `OutboundDispatchService` (`src/services/outbound-dispatch.service.ts`) and `OutboundWorker` (`src/workers/outbound.worker.ts`) with `CircuitBreaker`, `RateLimitError`/`Retry-After` handling, priority draining (live edits prioritized over backlog), and graceful SIGTERM/SIGINT drain
- [X] T055 [P] [US5] Implement `CheckpointModel` citing `data-model.md` `sync_checkpoints.entity_type`, `sync_checkpoints.last_reconciled_modstamp`, `sync_checkpoints.last_run_at`, `sync_checkpoints.last_run_status`, and `sync_checkpoints.records_scanned` in `src/models/checkpoint.model.ts`
- [X] T056 [US5] Implement `ReconciliationService` (`src/services/reconciliation.service.ts`) and `ReconciliationWorker` (`src/workers/reconciliation.worker.ts`) executing paginated modified-since queries through `InboundSyncService` with graceful `unsupported` fallback (`FR-015`), wiring into `src/server.ts`
- [X] T057 [P] [US5] Implement `JobAdminService` (`src/services/job-admin.service.ts`), `JobController` (`src/controllers/job.controller.ts`), and `job.routes.ts` (`GET /api/v1/jobs/dead-letter`, `POST /api/v1/jobs/dead-letter/:jobId/replay`) per `contracts/openapi.yaml`
- [X] T058 [P] [US5] Implement `ReconciliationController` (`src/controllers/reconciliation.controller.ts`), `reconciliation.routes.ts` (`POST /api/v1/reconciliation/trigger`), `HealthController` (`src/controllers/health.controller.ts`), and `health.routes.ts` (`GET /health`, `GET /metrics/sync`) per `contracts/openapi.yaml`, mounting all routers in `src/routes/index.ts`

**Checkpoint**: Service survives restarts and prolonged outages, enforces `<= 100 req/s` globally, recovers missed webhooks, and exposes dead-letter and health endpoints.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Final verification across type safety, security, performance/indexing, documentation, and quickstart validation.

- [X] T059 [P] Add README setup, environment variable, architecture, and migration documentation aligned with `quickstart.md` in `README.md`
- [X] T060 [P] Audit all Zod schemas, error responses, and logger calls to verify zero `any` usage, zero leaked secrets, and constant-time HMAC signature checks across `src/`
- [ ] T061 Run `npm run typecheck`, `npx drizzle-kit migrate`, and full `npm test` (`node --test`) suite verifying all scenarios in `specs/001-salesforce-portal-sync/quickstart.md` *(pending user `DATABASE_URL` setup in `.env`)*

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — start immediately.
- **Phase 2 (Foundational)**: Depends on Phase 1 — **BLOCKS all User Stories (`US1`–`US5`)**.
- **Phase 3 (`US1`, P1 🎯 MVP)**: Depends on Phase 2.
- **Phase 4 (`US2`, P1)**: Depends on Phase 3 (`InboundSyncService`, `OutboundIngestService`, `RecordStateModel`).
- **Phase 5 (`US3`, P2)**: Depends on Phase 4 (`FieldDiffService` + `RecordStateModel` locking).
- **Phase 6 (`US4`, P2)**: Depends on Phase 4 & Phase 5 (wires immutable audit logging across accepted, conflict, and echo/stale-guarded flows).
- **Phase 7 (`US5`, P3)**: Depends on Phase 3 & Phase 5 (upgrades `OutboundWorker`, `OutboundJobModel`, `SalesforceHttpClient`, and runs `ReconciliationService` through `InboundSyncService`).
- **Phase 8 (Polish)**: Depends on Phases 3–7 completion.

### Within Each User Story

1. Write unit/integration tests first (verify they fail prior to implementation).
2. Implement Drizzle models (`src/models/`).
3. Implement domain services (`src/services/`).
4. Implement workers (`src/workers/`), thin controllers (`src/controllers/`), and Express routes (`src/routes/`).
5. Run story tests to confirm green checkpoint before advancing.

---

## Parallel Example: User Story 1

```bash
# Run User Story 1 test authoring in parallel:
Task: "T019 [P] [US1] Write integration test for inbound webhook sync in tests/integration/us1-inbound-sync.test.ts"
Task: "T020 [P] [US1] Write integration test for outbound async sync in tests/integration/us1-outbound-sync.test.ts"

# Implement independent Drizzle models in parallel:
Task: "T021 [P] [US1] Portal model in src/models/portal.model.ts"
Task: "T022 [P] [US1] ID mapping model in src/models/id-mapping.model.ts"
Task: "T023 [P] [US1] User mapping model in src/models/user-mapping.model.ts"
Task: "T024 [P] [US1] Record state model in src/models/record-state.model.ts"
Task: "T025 [P] [US1] Outbound job model in src/models/outbound-job.model.ts"

# Implement thin controllers and routes in parallel after services:
Task: "T030 [P] [US1] Webhook controller and routes"
Task: "T031 [P] [US1] Portal event controller and routes"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete **Phase 1 (Setup)** + **Phase 2 (Foundational)**.
2. Complete **Phase 3 (`US1`)** and run `tests/integration/us1-*.test.ts` against PostgreSQL + Mock Salesforce Server.
3. Validate bidirectional create/update/soft-delete sync works end-to-end within `< 30s` before adding conflict resolution (`US2`), guards (`US3`), audit queries (`US4`), and outage/rate-limit resilience (`US5`).

### Incremental Delivery

1. **Setup + Foundation** (`T001`–`T018`) → Schema, middleware, HTTP skeleton, and Mock Salesforce ready.
2. **MVP (`US1`)** (`T019`–`T031`) → Bidirectional Customer/Contact sync working end-to-end.
3. **Concurrency & LWW (`US2`)** (`T032`–`T038`) → Field-level diffing + deterministic LWW convergence.
4. **Correctness Guards (`US3`)** (`T039`–`T044`) → Idempotency, out-of-order protection, loop prevention, parent-Customer deferral.
5. **Auditability (`US4`)** (`T045`–`T048`) → Immutable audit trail & query API.
6. **Production Resilience (`US5`)** (`T049`–`T058`) → `<= 100 req/s` limiter, circuit breaker, `SKIP LOCKED` lease recovery, dead-letter replay, modified-since reconciliation.
7. **Polish (`Phase 8`)** (`T059`–`T061`) → Docs, strict type/security audit, and full `quickstart.md` validation.
