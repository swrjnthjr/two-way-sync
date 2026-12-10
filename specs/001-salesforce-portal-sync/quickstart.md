# Quickstart & Validation Guide: Salesforce ↔ Portal Two-Way Sync

**Feature**: `001-salesforce-portal-sync` | **Date**: 2026-12-10

This guide describes how to run the synchronization service locally with PostgreSQL and the Mock Salesforce Server, and how to validate all 12 acceptance criteria (`AC-01`–`AC-12`).

---

## 1. Prerequisites

- **Node.js**: `>= 20.0.0`
- **PostgreSQL**: `>= 15` (running locally or via Docker)
- **Environment variables** (configured via `.env` — never committed):
  - `PORT` (e.g., `3000`)
  - `DATABASE_URL` (PostgreSQL connection string)
  - `SALESFORCE_BASE_URL` (points to Mock Salesforce Server locally)
  - `SALESFORCE_INTEGRATION_USER_ID` (integration actor ID used for echo loop detection)
  - `SALESFORCE_WEBHOOK_SECRET` (HMAC-SHA256 signing secret)
  - `SALESFORCE_RATE_LIMIT_RPS` (`100`)

---

## 2. Setup & Database Migration Commands

```bash
# 1. Install dependencies
npm install

# 2. Apply Drizzle Kit PostgreSQL schema migrations
npx drizzle-kit migrate

# 3. Verify strict TypeScript compilation
npm run typecheck

# 4. Run unit + PostgreSQL integration tests (Node.js built-in test runner)
npm test
```

---

## 3. Running Locally (Sync Service + Mock Salesforce API)

```bash
# Start synchronization service and background workers
npm run dev

# In a separate terminal (or via unified dev script), run Mock Salesforce Server
npm run dev:mock-salesforce
```

Verify readiness:
- `GET /health` returns HTTP `200` with PostgreSQL connectivity status.
- `GET /metrics/sync` returns queue depths, rate-limiter headroom, and circuit-breaker state (`CLOSED`).

---

## 4. End-to-End Validation Scenarios

Refer to [openapi.yaml](./contracts/openapi.yaml), [salesforce-integration-contract.md](./contracts/salesforce-integration-contract.md), and [data-model.md](./data-model.md) for payload schemas and table states.

1. **Inbound & Outbound Sync (`AC-01`, `AC-02`, `AC-12`)**:
   - Send a signed webhook (`POST /api/v1/webhooks/salesforce`) creating a Customer and Contact; verify Portal PostgreSQL tables and `sync_id_mappings` update within `< 30s`.
   - Submit a Portal update (`POST /api/v1/portal/events`); verify HTTP `202` returns immediately without blocking and Mock Salesforce reflects the update within `< 30s`.
2. **Concurrent Different-Field Merge (`AC-03`)**:
   - Update Customer `Name` in Mock Salesforce and Customer `Status` in Portal concurrently; verify both systems converge with both changes intact.
3. **Same-Field LWW Conflict & Audit (`AC-04`, `AC-08`)**:
   - Update Customer `Status` in both systems with distinct timestamps; verify the newer timestamp wins in both systems (with Salesforce winning exact ties) and `GET /api/v1/audit/customer/{portalId}` shows both `conflict_won` and `conflict_lost_superseded` entries.
4. **Idempotency, Out-of-Order & Loop Suppression (`AC-05`, `AC-06`, `AC-07`)**:
   - Replay the same `eventId` twice → verify single mutation and `status: "duplicate"`.
   - Send a webhook with an older `systemModstamp` → verify `status: "ignored_stale"` and no overwrite.
   - Trigger a Portal outbound write that causes Mock Salesforce to emit an echo webhook with `lastModifiedById = SALESFORCE_INTEGRATION_USER_ID` → verify `status: "ignored_echo"` and zero new outbound jobs.
5. **Restart Durability, Outage Recovery & Rate Limit (`AC-09`, `AC-10`, `AC-11`)**:
   - Enable `503` outage mode via `POST /mock-salesforce/admin/faults`, enqueue Portal updates, restart the sync service process, then disable outage mode.
   - Verify zero lost jobs, smooth backlog drain, reconciliation of suppressed webhooks (`POST /api/v1/reconciliation/trigger`), and `GET /mock-salesforce/admin/metrics` confirming `<= 100` requests in every 1-second window.
