# Data Model & PostgreSQL Schema Design: Salesforce ↔ Portal Two-Way Sync

**Feature**: `001-salesforce-portal-sync` | **Date**: 2026-12-10

All schemas are defined with **Drizzle ORM (`pgTable`)** and managed via **Drizzle Kit** migrations on **PostgreSQL**. Indexes and partial indexes are explicitly sized for ~5,000,000 Customer and Contact records.

---

## 1. PostgreSQL Enums

- `entity_type`: `'customer' | 'contact'`
- `source_system`: `'salesforce' | 'portal' | 'sync_convergence'`
- `inbound_event_status`: `'received' | 'processed' | 'ignored_echo' | 'ignored_stale' | 'deferred' | 'failed'`
- `outbound_job_status`: `'pending' | 'processing' | 'retry_scheduled' | 'completed' | 'dead_letter'`
- `outbound_operation`: `'create' | 'update' | 'convergence_writeback'`
- `audit_outcome`: `'accepted' | 'conflict_won' | 'conflict_lost_superseded'`

---

## 2. Portal Domain Entities (Portal-Owned Tables)

These tables represent the Portal's canonical business records in PostgreSQL. Inbound synchronization updates them inside the same ACID transaction as sync state and audit entries.

### `customers`

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `uuid` | PK, `DEFAULT gen_random_uuid()` | Native Portal identifier |
| `name` | `text` | `NOT NULL`, `CHECK (length(trim(name)) > 0)` | Required customer name |
| `status` | `text` | `NOT NULL` | Required lifecycle status (e.g., `Active`, `Inactive`) |
| `owner_id` | `text` | `NOT NULL` | Portal owner identifier (mapped via `user_mappings`) |
| `is_deleted` | `boolean` | `NOT NULL DEFAULT false` | Soft-delete / archive flag (`FR-003`) |
| `version` | `bigint` | `NOT NULL DEFAULT 1` | Monotonic Portal record version |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Creation timestamp |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Last business update timestamp |

### `contacts`

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `uuid` | PK, `DEFAULT gen_random_uuid()` | Native Portal identifier |
| `customer_id` | `uuid` | `NOT NULL`, FK → `customers(id) ON DELETE RESTRICT` | Enforces valid Customer association (`FR-004`) |
| `full_name` | `text` | `NOT NULL`, `CHECK (length(trim(full_name)) > 0)` | Required contact full name |
| `phone` | `text` | `NULL` | Optional contact phone |
| `email` | `text` | `NULL` | Optional contact email |
| `city` | `text` | `NULL` | Optional contact city |
| `owner_id` | `text` | `NOT NULL` | Portal owner identifier |
| `is_deleted` | `boolean` | `NOT NULL DEFAULT false` | Soft-delete / archive flag (`FR-003`) |
| `version` | `bigint` | `NOT NULL DEFAULT 1` | Monotonic Portal record version |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Creation timestamp |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Last business update timestamp |

**Indexes**:
- `idx_contacts_customer_id` on `(customer_id)`

---

## 3. Synchronization Service Entities

### `user_mappings`

Maps Salesforce CRM user IDs to Internal Business Portal user IDs for the required `Owner` attribute.

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `uuid` | PK, `DEFAULT gen_random_uuid()` | Row ID |
| `portal_user_id` | `text` | `NOT NULL`, `UNIQUE` | Portal owner ID |
| `salesforce_user_id` | `text` | `NOT NULL`, `UNIQUE` | Salesforce OwnerId |
| `display_name` | `text` | `NOT NULL` | Human-readable label for audit clarity |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — |

### `sync_id_mappings`

Bidirectional 1:1 identifier mapping between Portal UUIDs and Salesforce 15/18-char IDs (`FR-004`).

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `uuid` | PK, `DEFAULT gen_random_uuid()` | Mapping row ID |
| `entity_type` | `entity_type` | `NOT NULL` | `'customer'` or `'contact'` |
| `portal_id` | `uuid` | `NOT NULL` | Native Portal record ID |
| `salesforce_id` | `text` | `NOT NULL` | Native Salesforce record ID |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — |

**Indexes & Constraints**:
- `uq_sync_id_mappings_portal` `UNIQUE (entity_type, portal_id)`
- `uq_sync_id_mappings_salesforce` `UNIQUE (entity_type, salesforce_id)`

### `sync_record_states`

One row per synchronized record (~5M rows total), storing typed per-field last-accepted state (`value`, `lastModifiedAt`, `sourceSystem`, `actorId`) for field-level diffing (`FR-005`), LWW conflict resolution (`FR-006`), out-of-order rejection (`FR-009`), and loop echo detection (`FR-010`).

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `uuid` | PK, `DEFAULT gen_random_uuid()` | Row ID |
| `entity_type` | `entity_type` | `NOT NULL` | `'customer'` or `'contact'` |
| `portal_id` | `uuid` | `NOT NULL` | Native Portal record ID |
| `salesforce_id` | `text` | `NULL` | Populated once Salesforce ID is known |
| `field_states` | `jsonb` | `NOT NULL` | Typed map of tracked field → `{ value, lastModifiedAt, sourceSystem, actorId }` |
| `last_sf_modstamp` | `timestamptz` | `NULL` | Latest `SystemModstamp` observed from Salesforce |
| `last_portal_seq` | `bigint` | `NOT NULL DEFAULT 0` | Latest monotonic Portal sequence processed |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — |

**Tracked Fields in `field_states`**:
- **Customer**: `name`, `status`, `ownerId`, `isDeleted`
- **Contact**: `fullName`, `phone`, `email`, `city`, `ownerId`, `customerId`, `isDeleted`

**Indexes & Concurrency Control**:
- `uq_sync_record_states_portal` `UNIQUE (entity_type, portal_id)`
- `idx_sync_record_states_sf` on `(entity_type, salesforce_id)` `WHERE salesforce_id IS NOT NULL`
- **Locking**: Transactions updating `field_states` acquire `SELECT ... FROM sync_record_states WHERE entity_type = $1 AND portal_id = $2 FOR UPDATE` to serialize concurrent inbound and outbound changes on the same record cleanly.

### `sync_inbound_events`

Durable inbound webhook log enforcing idempotency (`FR-008`) and supporting deferred retries when a Contact arrives before its parent Customer.

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `uuid` | PK, `DEFAULT gen_random_uuid()` | Internal receipt ID |
| `source_system` | `text` | `NOT NULL DEFAULT 'salesforce'` | Event source |
| `event_id` | `text` | `NOT NULL` | Unique delivery/event key from Salesforce |
| `entity_type` | `entity_type` | `NOT NULL` | `'customer'` or `'contact'` |
| `salesforce_id` | `text` | `NOT NULL` | Source Salesforce ID |
| `source_modstamp` | `timestamptz` | `NOT NULL` | Salesforce `SystemModstamp` / `LastModifiedDate` |
| `modified_by_id` | `text` | `NOT NULL` | Salesforce `LastModifiedById` (echo detection) |
| `payload` | `jsonb` | `NOT NULL` | Validated webhook payload snapshot |
| `status` | `inbound_event_status` | `NOT NULL` | Processing outcome |
| `attempt_count` | `integer` | `NOT NULL DEFAULT 0` | For deferred parent-Customer retries |
| `next_retry_at` | `timestamptz` | `NULL` | Next retry timestamp if `status = 'deferred'` |
| `error_message` | `text` | `NULL` | Failure reason if `failed` or `deferred` |
| `received_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Receipt time |
| `processed_at` | `timestamptz` | `NULL` | Completion time |

**Indexes & Constraints**:
- `uq_sync_inbound_source_event` `UNIQUE (source_system, event_id)`
- `idx_sync_inbound_deferred` on `(next_retry_at)` `WHERE status = 'deferred'`

### `sync_outbound_jobs`

Durable PostgreSQL-backed outbound queue (`FR-002`, `FR-011`, `FR-012`, `FR-014`) supporting worker claiming via `FOR UPDATE SKIP LOCKED`, crash-safe lease recovery (`locked_until`), coalescing/ordering via `portal_seq`, and dead-letter observability.

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `bigserial` | PK | Monotonic job ID |
| `entity_type` | `entity_type` | `NOT NULL` | `'customer'` or `'contact'` |
| `portal_id` | `uuid` | `NOT NULL` | Target Portal record |
| `salesforce_id` | `text` | `NULL` | Null if outbound `create` before SF ID assigned |
| `operation` | `outbound_operation` | `NOT NULL` | `'create'`, `'update'`, or `'convergence_writeback'` |
| `changed_fields` | `jsonb` | `NOT NULL` | Map of field → `{ value, modifiedAt, actorId }` |
| `portal_seq` | `bigint` | `NOT NULL` | Monotonic sequence for ordering |
| `correlation_id` | `text` | `NOT NULL` | Trace/audit correlation ID |
| `status` | `outbound_job_status` | `NOT NULL DEFAULT 'pending'` | Job lifecycle state |
| `priority` | `smallint` | `NOT NULL DEFAULT 10` | `10` = live create/update, `20` = LWW convergence write-back, `30` = drained backlog |
| `attempt_count` | `integer` | `NOT NULL DEFAULT 0` | Retry counter |
| `max_attempts` | `integer` | `NOT NULL DEFAULT 12` | Bounded retry threshold |
| `next_attempt_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Eligible execution time |
| `locked_until` | `timestamptz` | `NULL` | Crash-recovery lease expiry |
| `locked_by` | `text` | `NULL` | Worker instance identifier |
| `last_error_code` | `text` | `NULL` | Last HTTP/API error classification |
| `last_error_message` | `text` | `NULL` | Last sanitized error summary |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Enqueued time |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Last state update |

**Indexes** (optimized for 5M+ record scale using partial indexes):
- `idx_sync_outbound_claimable` on `(priority, next_attempt_at, id)` `WHERE status IN ('pending', 'retry_scheduled')`
- `idx_sync_outbound_inflight_lease` on `(locked_until)` `WHERE status = 'processing'`
- `idx_sync_outbound_active_record` on `(entity_type, portal_id, portal_seq)` `WHERE status IN ('pending', 'processing', 'retry_scheduled')`
- `idx_sync_outbound_dead_letter` on `(updated_at DESC)` `WHERE status = 'dead_letter'`

### `sync_audit_logs`

Immutable append-only audit trail (`FR-007`) capturing every accepted field change and every superseded conflicting change.

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `id` | `bigserial` | PK | Monotonic audit sequence |
| `entity_type` | `entity_type` | `NOT NULL` | `'customer'` or `'contact'` |
| `portal_id` | `uuid` | `NOT NULL` | Portal record ID |
| `salesforce_id` | `text` | `NULL` | Mapped Salesforce ID if available |
| `field_name` | `text` | `NOT NULL` | Modified field name |
| `old_value` | `jsonb` | `NULL` | Prior field value (`null` on initial create) |
| `new_value` | `jsonb` | `NULL` | Proposed/accepted new value |
| `outcome` | `audit_outcome` | `NOT NULL` | `'accepted'`, `'conflict_won'`, or `'conflict_lost_superseded'` |
| `actor` | `text` | `NOT NULL` | User or integration actor identifier |
| `source_system` | `source_system` | `NOT NULL` | `'salesforce'`, `'portal'`, or `'sync_convergence'` |
| `change_timestamp` | `timestamptz` | `NOT NULL` | Source business modification timestamp |
| `event_id` | `text` | `NULL` | Webhook event ID if inbound |
| `correlation_id` | `text` | `NULL` | Correlation ID linking sync flow |
| `recorded_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Audit write timestamp |

**Indexes**:
- `idx_sync_audit_entity_time` on `(entity_type, portal_id, change_timestamp DESC, id DESC)`
- `idx_sync_audit_correlation` on `(correlation_id)` `WHERE correlation_id IS NOT NULL`

### `sync_checkpoints`

Stores per-entity modified-since reconciliation watermarks (`FR-015`).

| Column | Type | Constraints | Notes |
| ------ | ---- | ----------- | ----- |
| `entity_type` | `entity_type` | PK | `'customer'` or `'contact'` |
| `last_reconciled_modstamp` | `timestamptz` | `NOT NULL` | High-watermark `SystemModstamp` |
| `last_run_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Last reconciliation run |
| `last_run_status` | `text` | `NOT NULL` | `'ok' | 'degraded' | 'unsupported'` |
| `records_scanned` | `integer` | `NOT NULL DEFAULT 0` | Count scanned on last pass |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — |

---

## 4. State Transitions

### Outbound Job Lifecycle

```text
[pending] ──(worker claim via SKIP LOCKED)──▶ [processing]
   ▲                                               │
   │ (lease expired / restart recovery)            ├──(2xx success)──▶ [completed]
   └───────────────────────────────────────────────┤
                                                   ├──(429 / 5xx / timeout / missing parent)──▶ [retry_scheduled] ──(next_attempt_at <= now)──▶ [processing]
                                                   │
                                                   └──(4xx permanent validation error OR attempts >= max)──▶ [dead_letter] ──(manual operator replay)──▶ [pending]
```

### Inbound Event Processing Decision Flow

1. Insert `(source_system, event_id)` into `sync_inbound_events` (`ON CONFLICT DO NOTHING` / unique catch) → if duplicate, return `200 OK` (`idempotent`).
2. Check `modified_by_id === SALESFORCE_INTEGRATION_USER_ID`:
   - Diff payload against `sync_record_states.field_states`.
   - If all fields match last-synced state → mark `ignored_echo` and exit (`FR-010`).
   - If any field differs (rare concurrent edit), evaluate only differing fields.
3. For each differing field:
   - Compare `payload.systemModstamp` against `field_states[field].lastModifiedAt`.
   - If older → skip field (`FR-009`, stale).
   - If newer, check if an un-converged local Portal edit exists with `portalModAt > sfModstamp`:
     - If Portal edit is newer (`portalModAt > sfModstamp`): LWW keeps Portal value, writes `conflict_lost_superseded` audit entry for SF value, and enqueues `convergence_writeback` outbound job so Salesforce converges (`FR-006`).
     - If SF edit is newer (or timestamps equal → SF tie-breaker wins): update Portal table + `field_states` + `accepted`/`conflict_won` audit entry.
4. For `Contact` where `Associated Customer` lacks a mapping: mark `deferred` with `next_retry_at` and attempt on-demand parent lookup or retry after Customer arrives.
