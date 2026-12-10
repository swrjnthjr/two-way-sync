# Salesforce CRM ↔ Internal Portal Two-Way Sync Service

Bidirectional synchronization service between **Salesforce CRM** and an **Internal Business Portal** (PostgreSQL), built as a strict TypeScript **MVC modular monolith** using Node.js 20+, Express.js, Drizzle ORM, Drizzle Kit, and Zod.

## Architecture Overview

```text
src/
├── config/         # Zod-validated env loading & secret-safe structured logger
├── db/             # PostgreSQL pool, Drizzle ORM client & pgTable schema definitions
├── middleware/     # HMAC webhook verification, internal API auth, Zod validator, error handler
├── routes/         # Express route definitions
├── controllers/    # Thin HTTP handlers delegating to services
├── services/       # Field diffing, LWW conflict resolution, inbound/outbound/reconciliation logic
├── models/         # Drizzle repositories & justified row/queue locking
├── integrations/   # SalesforceClient adapter, GlobalRateLimiter (<=100 req/s), CircuitBreaker
├── workers/        # Outbound job worker (SKIP LOCKED), deferred inbound worker, reconciliation worker
├── shared/         # Typed AppError hierarchy & Zod payload schemas
└── mock-salesforce/# Local Mock Salesforce API server for development & integration tests
```

### Key Guarantees

- **Field-Level Merging & LWW Conflicts**: Tracks last-synced state per field (`sync_record_states`) under `SELECT ... FOR UPDATE`, preserving concurrent updates to distinct fields and resolving same-field conflicts via source-timestamp Last-Write-Wins (Salesforce wins exact timestamp ties) with convergence write-backs.
- **Idempotency, Ordering & Loop Prevention**: Deduplicates webhooks on `(source_system, event_id)`, enforces per-field `SystemModstamp` ordering and monotonic `portal_seq`, and suppresses echo webhooks from `SALESFORCE_INTEGRATION_USER_ID` paired with field diffing.
- **Durable Outbox & Rate Limiting**: Uses PostgreSQL `FOR UPDATE SKIP LOCKED` with lease recovery, exponential backoff, dead-letter isolation/replay, a shared sliding-window `GlobalRateLimiter` (`<= 100 req/s` across outbound writes, retries, and reconciliation), an outage `CircuitBreaker`, and modified-since reconciliation.
- **Immutable Audit History**: Records `accepted`, `conflict_won`, and `conflict_lost_superseded` transitions in `sync_audit_logs`.

## Setup

1. **Prerequisites**: Node.js `>= 20.0.0` and PostgreSQL `>= 15`.
2. **Install dependencies**:
   ```bash
   npm install
   ```
3. **Configure environment**:
   ```bash
   cp .env.example .env
   # Update DATABASE_URL, SALESFORCE_WEBHOOK_SECRET, INTERNAL_API_KEY, etc.
   ```
4. **Run Drizzle Kit migrations**:
   ```bash
   npm run db:migrate
   ```

## Running Locally

```bash
# Terminal 1: Mock Salesforce API server (for local development/testing)
npm run dev:mock-salesforce

# Terminal 2: Two-way sync service + background workers
npm run dev
```

## Verification Commands

```bash
# Strict TypeScript check & production build
npm run typecheck
npm run build

# Unit tests (no database required)
npm run test:unit

# Full test suite (unit + PostgreSQL integration tests; requires DATABASE_URL)
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/two_way_sync npm test
```

## API Endpoints

- `GET /health` — Service and PostgreSQL health check
- `GET /metrics/sync` — Circuit breaker state, rate-limiter telemetry, job/event counts, and checkpoints
- `POST /api/v1/webhooks/salesforce` — Signed inbound Salesforce webhook (`X-Salesforce-Signature`)
- `POST /api/v1/portal/events` — Internal Portal change ingestion (`X-Internal-Api-Key`)
- `GET /api/v1/audit/:entityType/:portalId` — Immutable field-level audit history (`X-Internal-Api-Key`)
- `GET /api/v1/jobs/dead-letter` — List permanent-failure outbound jobs (`X-Internal-Api-Key`)
- `POST /api/v1/jobs/dead-letter/:jobId/replay` — Replay a dead-letter job (`X-Internal-Api-Key`)
- `POST /api/v1/reconciliation/trigger` — Trigger modified-since reconciliation (`X-Internal-Api-Key`)
