# Salesforce CRM ↔ Internal Portal Two-Way Sync Service

Bidirectional synchronization service between **Salesforce CRM** and an **Internal Business Portal** (PostgreSQL), designed for ~5,000,000 Customer and Contact records. Built as a strict TypeScript **MVC modular monolith** using Node.js 20+, Express.js, PostgreSQL, Drizzle ORM, Drizzle Kit, Zod, and the Node.js built-in test runner.

---

## Architecture & Design Overview

```text
src/
├── config/          # Zod-validated env loader & secret-safe structured JSON logger
├── db/              # PostgreSQL pool, Drizzle client & typed pgTable schemas
├── middleware/      # HMAC webhook signature check, internal API auth, Zod validator, error handler
├── routes/          # Express route definitions
├── controllers/     # Thin HTTP handlers (request parsing + response mapping only)
├── services/        # Field diffing, LWW conflict resolution, inbound/outbound/reconciliation flows
├── models/          # Drizzle repositories + justified FOR UPDATE / SKIP LOCKED locking
├── integrations/    # SalesforceClient adapter, sliding-window GlobalRateLimiter, CircuitBreaker
├── workers/         # Outbound job worker, deferred Contact retry worker, reconciliation worker
├── shared/          # Typed AppError hierarchy & shared Zod DTO/normalization schemas
└── mock-salesforce/ # Lightweight local Mock Salesforce server for dev & integration tests
```

### Key Behavioral Guarantees

- **Field-Level Merging (`FR-005`)**: Compares incoming snapshots/partial payloads against per-record `sync_record_states.field_states`, ignoring omitted fields while preserving explicit `null` clears on optional Contact attributes (`phone`, `email`, `city`).
- **Deterministic Conflict Resolution (`FR-006`)**: Resolves same-field concurrent updates via Last-Write-Wins (LWW) using source modification timestamps (`SystemModstamp` vs. Portal `changeTimestamp`), with Salesforce CRM winning exact timestamp ties and enqueuing `convergence_writeback` jobs when Portal wins.
- **Idempotency, Ordering & Loop Prevention (`FR-008`, `FR-009`, `FR-010`)**:
  - Deduplicates webhooks transactionally on `(source_system, event_id)` in `sync_inbound_events`.
  - Rejects out-of-order stale Salesforce field updates via `SystemModstamp` and enforces monotonic `portal_seq` ordering on outbound ingest.
  - Suppresses echo webhooks originating from `SALESFORCE_INTEGRATION_USER_ID` (`LastModifiedById`) paired with field-level diffing, including in-flight outbound `create` echoes.
- **Referential Integrity & Soft Deletes (`FR-003`, `FR-004`)**: Synchronizes Customer/Contact creations, updates, and soft-delete flags (`is_deleted`) while preserving ID mappings (`sync_id_mappings`) and Contact-to-Customer links; defers Contact webhooks arriving before their parent Customer up to 3 retries (`DEFERRED_INBOUND_MAX_ATTEMPTS=3`).
- **Durable Outbox, Rate Limiting & Outage Recovery (`FR-011`–`FR-015`)**:
  - Persists outbound jobs in PostgreSQL (`sync_outbound_jobs`) claimed via `FOR UPDATE SKIP LOCKED` with crash-safe lease recovery (`locked_until`).
  - Wraps all Salesforce calls (creates, updates, retries, convergence write-backs, and reconciliation queries) with a shared sliding-window `GlobalRateLimiter` enforcing `<= 100 req/s`.
  - Uses a `CircuitBreaker` to pause bulk dispatches during Salesforce outages (up to 6 hours), resumes automatically, isolates permanent `4xx` errors into `dead_letter`, and runs periodic/post-outage `queryModifiedSince` reconciliation.
- **Immutable Audit History (`FR-007`)**: Appends `accepted`, `conflict_won`, and `conflict_lost_superseded` transitions to `sync_audit_logs`.

---

## Prerequisites

- **Node.js**: `>= 20.0.0` (tested on Node `v22.21.0`)
- **PostgreSQL**: `>= 15`

---

## Environment Configuration

Copy `.env.example` to `.env` and fill in your PostgreSQL connection string and secrets:

```bash
cp .env.example .env
```

| Variable | Required | Default / Example | Purpose |
| -------- | -------- | ----------------- | ------- |
| `PORT` | No | `3000` | HTTP server port (`0` allowed for ephemeral test binding) |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `LOG_LEVEL` | No | `info` | `debug` \| `info` \| `warn` \| `error` |
| `DATABASE_URL` | **Yes** | `postgresql://postgres:postgres@localhost:5432/two_way_sync` | PostgreSQL connection string |
| `SALESFORCE_BASE_URL` | **Yes** | `http://localhost:4001/mock-salesforce` | Salesforce API or local Mock Salesforce URL |
| `SALESFORCE_INTEGRATION_USER_ID` | No | `sf-integration-user-001` | Actor ID stamped on outbound writes for echo loop prevention |
| `SALESFORCE_API_TOKEN` | No | `dev-sf-token` | Bearer token for outbound Salesforce API calls |
| `SALESFORCE_WEBHOOK_SECRET` | **Yes** | `replace-with-hmac-webhook-secret` | HMAC-SHA256 secret (`>= 8` chars) verifying `X-Salesforce-Signature` |
| `SALESFORCE_RATE_LIMIT_RPS` | No | `100` | Global outbound request ceiling (`1`–`100` req/s) |
| `INTERNAL_API_KEY` | **Yes** | `replace-with-internal-api-key` | Auth key (`>= 8` chars) for `/api/v1/portal/*`, `/audit/*`, `/jobs/*`, `/reconciliation/*` |
| `OUTBOUND_WORKER_POLL_MS` | No | `250` | Outbound job polling interval (ms) |
| `OUTBOUND_WORKER_BATCH_SIZE` | No | `25` | Jobs claimed per worker tick |
| `OUTBOUND_JOB_LEASE_MS` | No | `30000` | Lease duration before crashed in-flight jobs are reclaimed |
| `OUTBOUND_JOB_MAX_ATTEMPTS` | No | `12` | Max transient retry attempts before moving job to `dead_letter` |
| `DEFERRED_INBOUND_POLL_MS` | No | `1000` | Poll interval for deferred Contact webhooks |
| `DEFERRED_INBOUND_MAX_ATTEMPTS` | No | `3` | Max retries for Contacts waiting on a parent Customer |
| `RECONCILIATION_INTERVAL_MS` | No | `60000` | Periodic modified-since reconciliation interval |
| `CIRCUIT_BREAKER_FAILURE_THRESHOLD` | No | `5` | Consecutive `5xx`/network failures to open outage circuit breaker |
| `CIRCUIT_BREAKER_RESET_TIMEOUT_MS` | No | `15000` | Cooldown before `HALF_OPEN` probe (`>= 500` ms) |
| `MOCK_SALESFORCE_PORT` | No | `4001` | Port for local Mock Salesforce Server |
| `MOCK_SALESFORCE_TARGET_WEBHOOK_URL` | No | `http://localhost:3000/api/v1/webhooks/salesforce` | Webhook callback URL used by Mock Salesforce |

---

## Setup & Database Migrations

```bash
# 1. Install dependencies
npm install

# 2. Apply PostgreSQL migrations (reads DATABASE_URL from .env)
npm run db:migrate

# (Optional) Regenerate SQL migrations after schema edits
npm run db:generate
```

> **Note on `user_mappings`**: Customer and Contact `ownerId` values are resolved against `user_mappings`. Unmapped owners throw a `ValidationError` (`400`) rather than silently falling back. Seed your Portal ↔ Salesforce user mappings into `user_mappings` before sending live sync traffic.

---

## How to Start

### Development Mode (Sync Service + Local Mock Salesforce)

Run the Mock Salesforce Server and the Sync Service in two terminals:

```bash
# Terminal 1: Start Mock Salesforce API server (http://localhost:4001/mock-salesforce)
npm run dev:mock-salesforce

# Terminal 2: Start Two-Way Sync Service + background workers (http://localhost:3000)
npm run dev
```

### Production Build & Start

```bash
npm run build
npm start
```

Verify the service is running:

```bash
curl -s http://localhost:3000/health
# {"status":"ok","database":"connected"}

curl -s http://localhost:3000/metrics/sync
```

---

## How to Test

All tests use the **Node.js built-in test runner (`node --test`)** with strict TypeScript compilation.

```bash
# 1. Strict TypeScript typecheck
npm run typecheck

# 2. Unit tests only (no PostgreSQL required)
npm run test:unit

# 3. Integration tests only (requires configured DATABASE_URL + migrated DB; runs sequentially)
npm run test:integration

# 4. Full test suite (unit + integration)
npm test
```

### Test Suite Coverage

| Suite | File | Scope |
| ----- | ---- | ----- |
| Unit — Field Diffing | [field-diff.service.test.ts](tests/unit/field-diff.service.test.ts) | Snapshot diffing, ignored omitted fields, explicit `null` clears |
| Unit — LWW Conflicts | [conflict-resolution.service.test.ts](tests/unit/conflict-resolution.service.test.ts) | Timestamp LWW, Salesforce tie-breaker, convergence write-back flag |
| Unit — Inbound Guards | [inbound-guards.test.ts](tests/unit/inbound-guards.test.ts) | `LastModifiedById` echo suppression & mixed-field stale rejection |
| Unit — Rate Limit & Breaker | [rate-limiter-circuit-breaker.test.ts](tests/unit/rate-limiter-circuit-breaker.test.ts) | Sliding-window `<= req/s` ceiling & `CLOSED`/`OPEN`/`HALF_OPEN` transitions |
| Integration — US1 Inbound | [us1-inbound-sync.test.ts](tests/integration/us1-inbound-sync.test.ts) | `AC-01`: HMAC auth, create/update/soft-delete sync, unmapped owner error |
| Integration — US1 Outbound | [us1-outbound-sync.test.ts](tests/integration/us1-outbound-sync.test.ts) | `AC-02`, `AC-12`: Internal auth, async `202` ingest, SF propagation & FK mapping |
| Integration — US2 Concurrency | [us2-concurrency-conflicts.test.ts](tests/integration/us2-concurrency-conflicts.test.ts) | `AC-03`, `AC-04`: Distinct-field survival & LWW convergence write-back |
| Integration — US3 Guards | [us3-idempotency-ordering-loops.test.ts](tests/integration/us3-idempotency-ordering-loops.test.ts) | `AC-05`–`AC-07`: Duplicate dedupe, stale rejection, echo suppression, 3-retry Contact deferral |
| Integration — US4 Audit | [us4-audit-history.test.ts](tests/integration/us4-audit-history.test.ts) | `AC-08`: Immutable audit log & `GET /api/v1/audit/:entityType/:portalId` |
| Integration — US5 Resilience | [us5-resilience-ratelimit-reconcile.test.ts](tests/integration/us5-resilience-ratelimit-reconcile.test.ts) | `AC-09`–`AC-11`: Restart durability, `503` outage recovery, `429` + rate cap, dead-letter replay, reconciliation |

---

## API Reference & Quick Examples

### Sync Service Endpoints

| Method & Path | Auth | Description |
| ------------- | ---- | ----------- |
| `GET /health` | None | Service & PostgreSQL connectivity check |
| `GET /metrics/sync` | None | Circuit breaker state, rate-limiter telemetry, job/event counts, checkpoints |
| `POST /api/v1/webhooks/salesforce` | `X-Salesforce-Signature` (HMAC-SHA256) | Receive Customer/Contact webhooks from Salesforce |
| `POST /api/v1/portal/events` | `X-Internal-Api-Key` or `Bearer` | Ingest asynchronous Portal create/update/soft-delete events (`202 Accepted`) |
| `GET /api/v1/audit/:entityType/:portalId` | `X-Internal-Api-Key` or `Bearer` | Query immutable field-level audit history |
| `GET /api/v1/jobs/dead-letter` | `X-Internal-Api-Key` or `Bearer` | List permanent-failure outbound jobs |
| `POST /api/v1/jobs/dead-letter/:jobId/replay` | `X-Internal-Api-Key` or `Bearer` | Reset a dead-letter job back to `pending` |
| `POST /api/v1/reconciliation/trigger` | `X-Internal-Api-Key` or `Bearer` | Trigger modified-since reconciliation (`{ entityType?, since? }`) |

#### Example: Ingest a Portal Change & Inspect Audit History

```bash
curl -X POST http://localhost:3000/api/v1/portal/events \
  -H "Content-Type: application/json" \
  -H "X-Internal-Api-Key: replace-with-internal-api-key" \
  -d '{
    "entityType": "customer",
    "portalId": "11111111-1111-4111-8111-111111111111",
    "operation": "create",
    "actorId": "portal-user-001",
    "changeTimestamp": "2026-12-10T10:00:00.000Z",
    "portalSeq": 1,
    "fields": {
      "name": "Acme Corp",
      "status": "Active",
      "ownerId": "portal-user-001"
    }
  }'

curl -H "X-Internal-Api-Key: replace-with-internal-api-key" \
  http://localhost:3000/api/v1/audit/customer/11111111-1111-4111-8111-111111111111
```

### Mock Salesforce Endpoints (Local Dev Only)

- `POST/PATCH/GET /mock-salesforce/sobjects/Account` & `/sobjects/Contact`
- `GET /mock-salesforce/query/modified-since?entityType=customer&since=...`
- `POST /mock-salesforce/admin/faults` — Inject `outageStatus` (`503`), `throttleEveryN` (`429`), `validationErrorNext` (`400`), `delayMs`, `suppressWebhooks`, or `modifiedSinceUnsupported`
- `GET /mock-salesforce/admin/metrics` — Inspect recorded outbound requests per second (`maxRequestsPerSecond`)
- `POST /mock-salesforce/admin/reset` — Reset in-memory records, metrics, and fault flags

---

## Design Specifications

- [Feature Specification](specs/001-salesforce-portal-sync/spec.md)
- [Implementation Plan](specs/001-salesforce-portal-sync/plan.md)
- [Data Model & Indexes](specs/001-salesforce-portal-sync/data-model.md)
- [OpenAPI Contract](specs/001-salesforce-portal-sync/contracts/openapi.yaml)
- [Salesforce Integration & Mock Contract](specs/001-salesforce-portal-sync/contracts/salesforce-integration-contract.md)
