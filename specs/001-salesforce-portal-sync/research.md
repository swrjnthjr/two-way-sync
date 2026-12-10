# Phase 0 Research: Salesforce CRM & Internal Portal Two-Way Sync

**Feature**: `001-salesforce-portal-sync` | **Date**: 2026-12-10

## 1. Sync State Storage Granularity at 5 Million Records

- **Decision**: Store one `sync_record_states` row per synchronized entity (`(entity_type, mapping_id)`), holding a typed JSONB (or explicit per-field) structure for each tracked field's last-synced value, last-accepted source timestamp (`SystemModstamp` / portal change timestamp), tie-breaker origin, and `last_synced_hash`/actor metadata, paired with row-level pessimistic locking (`SELECT ... FOR UPDATE`) during state transitions.
- **Rationale**: At ~5,000,000 Customer and Contact records (~6 tracked fields each), a normalized per-field table would contain ~30,000,000 rows, multiplying index footprint and requiring multi-row joins/locks on every webhook or outbound job. A single row per record keeps the working table at ~5M rows, allows atomic row-level serialization (`FOR UPDATE`) when inbound webhooks and outbound portal updates touch the same record concurrently, and keeps Drizzle ORM reads/updates to a single index lookup per event.
- **Alternatives Considered**:
  - *One row per `(record, field)` (~30M rows)*: Rejected due to 6x table/index bloat and multi-row locking complexity on full-record webhook snapshots.
  - *Stateless diffing directly against Portal tables*: Rejected because Portal business tables do not inherently store per-field source timestamps, `LastModifiedById` origin, or Salesforce-side `SystemModstamp` needed for LWW and out-of-order protection.

## 2. Drizzle ORM Usage vs. Justified Raw SQL

- **Decision**: Use Drizzle ORM's typed query builder (`db.select`, `db.insert`, `db.update`, `db.transaction`) for all standard CRUD, ID mapping, audit logging, and checkpoint operations. Restrict raw SQL (via Drizzle's parameterized `sql` tag) strictly to two concurrency-critical operations:
  1. **Atomic job claiming (`FOR UPDATE SKIP LOCKED`)**: Claiming a batch of due outbound jobs (`status IN ('pending', 'retry_scheduled') AND next_attempt_at <= NOW()`) without blocking concurrent worker loops or double-claiming jobs.
  2. **Record-level serialization lock (`SELECT ... FOR UPDATE`)**: Acquiring an exclusive row lock on `sync_record_states` inside a transaction when evaluating field-level LWW diffs and writing portal state + audit logs + outbound convergence jobs.
- **Rationale**: Preserves compile-time TypeScript safety and clean MVC model boundaries for ~95% of database interactions while leveraging PostgreSQL's native `SKIP LOCKED` and row-locking primitives required for durable job queues and race-free field-level concurrency.
- **Alternatives Considered**:
  - *External queue infrastructure (Redis/BullMQ/RabbitMQ)*: Rejected per Constitution Principle II ("Additional technologies... MUST NOT be introduced unless clearly justified") and user requirement to use PostgreSQL capabilities for durable job processing.
  - *Serializable isolation retries only*: Rejected under burst load because `FOR UPDATE` on a single `sync_record_states` row avoids retry storms when concurrent inbound/outbound updates hit the same record.

## 3. Portal Ordering, Change Ingestion, and Versioning (Resolving Unknown #4)

- **Decision**: Support two clean ingestion boundaries into the sync service while keeping the Portal as the owner of its PostgreSQL database:
  1. **PostgreSQL Transactional Outbox / Change Trigger or Event API**: The sync service exposes a validated internal endpoint (`POST /api/v1/portal/events`) for Portal-emitted change events AND supports reading from a durable PostgreSQL outbox/change table (`portal_outbox_events` or direct service method in integrated tests). Each Portal change carries a `changeTimestamp` (UTC) and a strictly increasing per-event sequence (`portalEventSeq` via PostgreSQL `BIGSERIAL`) so outbound updates for the same record are never applied out of order.
  2. **Monotonic Ordering Rule**: Outbound jobs for the same `(entity_type, portal_id)` track the Portal `portalEventSeq` and `sourceModifiedAt`. If multiple edits occur to the same record before the worker dispatches, pending field updates can be coalesced safely (preserving each field's latest `sourceModifiedAt`) or ordered strictly by `portalEventSeq`.
- **Rationale**: Using a database-backed monotonic sequence alongside UTC timestamps guarantees deterministic ordering even when two portal edits occur within the same millisecond, while keeping the Portal decoupled via a clean API/outbox boundary.
- **Alternatives Considered**:
  - *Timestamp-only ordering on Portal changes*: Rejected because sub-millisecond or clock-skewed edits can tie or invert order.
  - *Polling full Portal Customer/Contact tables (5M rows)*: Rejected as prohibitively expensive and unable to meet the 30-second SLA.

## 4. Global 100 req/s Rate Limiting & 6-Hour Outage Recovery

- **Decision**: Implement a shared, in-process **Sliding-Window / Token-Bucket Rate Limiter** (`GlobalRateLimiter`) enforcing `<= 100` requests per 1-second window across **all** Salesforce HTTP traffic (initial outbound creates/updates, retries, LWW convergence write-backs, and modified-since reconciliation queries), combined with:
  - **Priority Quota Allocation**: Reserve capacity for live outbound mutations and retries first; throttle outage backlog drain (e.g., capping drain concurrency/rate so live edits still meet the <30s SLA) and schedule periodic reconciliation queries using remaining budget.
  - **Outage Circuit Breaker**: When Salesforce returns consecutive `5xx`/network timeouts, transition the outbound dispatcher to `OPEN` (pausing bulk dispatches and probing at bounded exponential backoff up to 60s) so pending jobs remain safely persisted in `sync_outbound_jobs` without pointless retry churn.
  - **Transient vs. Permanent Error Classification**:
    - `429 Too Many Requests` (respecting `Retry-After`), `5xx`, and network timeouts -> transient (`retry_scheduled` with exponential backoff + jitter).
    - `400 Bad Request` / `422 Unprocessable Entity` / validation errors -> permanent (`dead_letter` / `failed_permanent`, zero automatic retries, surfaced via observability endpoint for operator inspection and manual replay).
  - **Optional Multi-Record Batch Adapter (`Unknown #8`)**: Isolate single-record vs. batch updates behind the `SalesforceClient` adapter interface (`integrations/salesforce/`). Default to single-record API calls (sufficient for `<=20` edits/s sustained and `<=50` edits/s burst under the 100 req/s cap, and draining a 6-hour outage at 20 edits/s in ~1.2–2 hours at ~80–100 req/s—even faster with per-record coalescing), while keeping a clean `supportsBatchUpdate` capability flag if production Salesforce enables Composite/Collections batching.
- **Rationale**: Wrapping the single `SalesforceClient` transport with the `GlobalRateLimiter` makes it structurally impossible for competing workers, retries, or reconciliation jobs to breach 100 req/s.
- **Alternatives Considered**:
  - *Per-worker independent rate limits (e.g., 5 workers × 20 req/s)*: Rejected because uneven worker activity underutilizes capacity during bursts and cannot share retry-after pauses cleanly.
  - *Distributed Redis rate limiter*: Rejected for the modular monolith v1 to avoid unnecessary infrastructure; can be swapped behind the `RateLimiter` interface if horizontal multi-instance scaling is later required.

## 5. Inbound Webhook Validation, Idempotency, and Parent-Before-Child Ordering

- **Decision**:
  - **Webhook Security**: Verify HMAC-SHA256 signature (or shared webhook secret header using constant-time comparison) on raw request body in Express middleware, then validate payload schema strictly with Zod before returning `202 Accepted` / `200 OK` or persisting.
  - **Idempotency**: Persist `(source_system, event_id)` in `sync_inbound_events` with a `UNIQUE` constraint inside the processing transaction. Duplicate deliveries hit the unique constraint (or existing `processed` state) and return `200 OK` idempotently without mutating records or enqueuing outbound jobs.
  - **Customer-Before-Contact Referential Integrity**: If a Contact webhook (or outbound Contact job) arrives whose `Associated Customer` has no `sync_id_mappings` entry yet, persist it in a `deferred` / `retry_scheduled` state with short backoff (e.g., 2s → 5s → 15s) or fetch/sync the parent Customer via `SalesforceClient` on-demand (counting against the 100 req/s rate limiter) before retrying Contact persistence.
- **Rationale**: Combining transactional `UNIQUE` idempotency keys with automatic parent-Customer lookup/deferral prevents both duplicate mutations and orphan Contact failures during concurrent Customer+Contact creation bursts.
- **Alternatives Considered**:
  - *In-memory LRU deduplication cache*: Rejected because application restarts would lose deduplication history and allow duplicate processing.
  - *Immediate `400` rejection for missing parent Customer*: Rejected because Salesforce webhook delivery order between a newly created Customer and its new Contact is not guaranteed.

## 6. Testing Strategy with Node.js Built-in Test Runner & Mock Salesforce API

- **Decision**: Use TypeScript (`strict: true`) compiled/executed with Node.js 20+ and the built-in `node --test` runner (`node:test` and `node:assert/strict`). Build a lightweight **Mock Salesforce Express Server** (and matching `SalesforceClient` HTTP adapter) inside the repository for local development and automated end-to-end tests that supports:
  - Configurable latency, `429` rate-limit injection, `5xx` outage simulation (for outage & recovery tests), and `400`/`422` validation errors.
  - Recording request timestamps to assert total outbound call rate never exceeds 100 req/s (including retries).
  - Emitting signed webhooks back to the sync service with `SystemModstamp` and `LastModifiedById` (testing echo loop suppression vs. genuine user edits).
  - Querying records modified since a timestamp (`GET /mock-salesforce/records/modified-since`) for missed-webhook reconciliation verification.
- **Rationale**: Satisfies all 12 acceptance criteria (`AC-01` through `AC-12`) deterministically in CI/local runs without external Salesforce sandboxes or third-party test frameworks.
- **Alternatives Considered**:
  - *Jest or Vitest*: Rejected per explicit user stack requirement ("Node.js built-in test runner").
  - *In-memory-only mocks without HTTP/PostgreSQL integration*: Rejected because durability across restarts, `SKIP LOCKED` concurrency, Drizzle migrations, and real HTTP rate limiting must be verified end-to-end.
