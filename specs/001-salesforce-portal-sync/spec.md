# Feature Specification: Two-Way Synchronization Between Salesforce CRM and Internal Business Portal

**Feature Branch**: `001-salesforce-portal-sync` (not yet initialized in version control)

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "Build a two-way synchronization system between Salesforce CRM and an internal business portal. Sales teams use Salesforce CRM and finance/customer success teams use an internal portal (PostgreSQL) to create and update Customer and Contact records (~5M total records), maintaining data integrity, field-level concurrency, conflict resolution, audit history, idempotency, out-of-order protection, loop prevention, durable outbound jobs, rate limiting (100 req/s including retries), and recovery from up to 6-hour Salesforce outages."

## Clarifications

### Session 2026-12-10

- Q: Which deterministic conflict-resolution policy should select the winning value when both Salesforce CRM and the Internal Business Portal independently update the same field before synchronization completes? → A: Last-Write-Wins (LWW) using the source change timestamp with a deterministic tie-breaker (Salesforce CRM wins equal timestamps).
- Q: What payload granularity and timestamp contract should the synchronization service expect from Salesforce CRM webhooks (and mirror in the local mock Salesforce API) to detect changed fields and order events? → A: Source modification timestamp (`SystemModstamp` / `LastModifiedDate`) combined with local field-level diffing against last-synced state (supporting full snapshots and safely ignoring omitted fields).
- Q: How should the synchronization service distinguish genuine Salesforce user edits from echoed webhooks caused by its own outbound Portal-to-Salesforce updates? → A: Authenticate outbound updates using a dedicated Salesforce integration user (`LastModifiedById`) combined with field-level diffing against last-synced state.
- Q: What peak portal/CRM edit workload must satisfy the 30-second synchronization SLA, and should outage recovery include modified-since reconciliation queries to recover missed inbound webhooks? → A: Moderate workload (<=20 edits/sec sustained, <=50 edits/sec burst) plus periodic and post-outage modified-since reconciliation queries (supported in the mock Salesforce API, subject to live Salesforce query support).
- Q: Should Customer and Contact deletions (hard delete or soft deactivation) synchronize between Salesforce CRM and the Internal Business Portal, or are only record creations and updates in scope? → A: Synchronize soft-delete / archive flags bidirectionally in both systems while preserving ID mappings, Contact referential integrity, and immutable audit history; hard physical deletions are out of scope.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Bidirectional Customer and Contact Synchronization (Priority: P1)

Sales teams create and update Customer and Contact records in Salesforce CRM, while finance and customer success teams create and update the same Customer and Contact records in the Internal Business Portal. Changes made in either system are validated and reflected in the counterpart system within 30 seconds under normal operating conditions without slowing down portal users, while preserving valid Customer-Contact associations.

**Why this priority**: Reliable two-way propagation of Customer and Contact records is the core business capability; without it, sales and finance/customer success operate on stale, inconsistent data.

**Independent Test**: Create and update a Customer and an associated Contact in Salesforce CRM and verify they appear in the Internal Business Portal within 30 seconds; then create and update a Customer and Contact in the Internal Business Portal and verify the changes appear in Salesforce CRM within 30 seconds while portal actions complete immediately.

**Acceptance Scenarios**:

1. **Given** a valid Customer or Contact create/update notification is sent by Salesforce CRM, **When** the Internal Business Portal receives and validates the payload, **Then** the corresponding Customer or Contact record (and its cross-system ID mapping) is created or updated accurately in the portal within 30 seconds.
2. **Given** a user creates or updates a Customer or Contact in the Internal Business Portal, **When** the portal accepts the change, **Then** the user action completes without waiting for Salesforce CRM, and an asynchronous outbound update applies the change to the corresponding Salesforce record within 30 seconds.
3. **Given** a Contact is created or updated in either system, **When** the change is synchronized, **Then** the Contact remains linked to a valid mapped Customer in the target system.
4. **Given** an incoming webhook payload fails schema or referential validation (e.g., missing required field or invalid payload signature/structure), **When** the portal processes it, **Then** the payload is rejected without corrupting existing portal data and the rejection is logged for operator visibility.

---

### User Story 2 - Field-Level Merging and Deterministic Conflict Resolution (Priority: P1)

Teams frequently edit records concurrently across both systems. When Salesforce CRM updates one field (such as Customer Name) and the Internal Business Portal independently updates a different field (such as Customer Status) on the same record, both edits survive synchronization. When both systems independently modify the exact same field before synchronization completes, a deterministic rule resolves the conflict so both systems converge on the same value while preserving both competing changes.

**Why this priority**: In an active two-way sync across ~5 million records, concurrent updates are inevitable; silent overwrites of unrelated fields or non-deterministic outcomes directly violate data integrity.

**Independent Test**: Trigger concurrent updates to two different fields on the same Customer across Salesforce CRM and the portal and verify both field values persist in both systems. Then trigger concurrent updates to the same field across both systems and verify both systems converge on the same deterministically chosen value.

**Acceptance Scenarios**:

1. **Given** Salesforce CRM updates a Customer's `Name` while the Internal Business Portal independently updates the same Customer's `Status`, **When** both synchronization flows complete, **Then** both systems hold the updated `Name` and the updated `Status`.
2. **Given** Salesforce CRM and the Internal Business Portal independently update the same field on the same record before either update is synchronized, **When** synchronization completes, **Then** Last-Write-Wins (using source change timestamp, with Salesforce CRM winning exact timestamp ties) deterministically selects the winning value and both systems converge on that exact value.

---

### User Story 3 - Idempotent, Ordered, and Loop-Free Event Processing (Priority: P2)

Webhook deliveries from Salesforce CRM may arrive multiple times, arrive out of chronological order, or occur as echoes of updates just pushed from the Internal Business Portal. The system processes every incoming event safely so duplicate deliveries produce no duplicate mutations or outbound calls, older events never overwrite newer accepted field values, and synchronized updates do not trigger infinite back-and-forth synchronization loops.

**Why this priority**: Without idempotency, ordering guards, and loop prevention, a bidirectional sync system will corrupt newer data, multiply API traffic against the 100 req/s ceiling, or enter infinite feedback loops.

**Independent Test**: Deliver the same webhook twice, deliver a newer webhook followed by an older webhook for the same field, and observe the webhook emitted after an outbound portal update—verifying zero duplicate mutations, zero stale overwrites, and zero echo outbound jobs.

**Acceptance Scenarios**:

1. **Given** the exact same Salesforce webhook event is delivered multiple times, **When** the portal processes each delivery, **Then** the business state changes at most once and no duplicate outbound synchronization job is triggered.
2. **Given** a newer change for a specific field has already been accepted, **When** an older webhook event for that same field arrives out of order, **Then** the older event does not overwrite the newer field value.
3. **Given** an outbound update from the Internal Business Portal modifies a record in Salesforce CRM and causes Salesforce to emit a webhook, **When** the portal receives that echoed webhook, **Then** the system recognizes it as synchronization-originated and does not trigger another outbound update.

---

### User Story 4 - Immutable Field-Level Audit History (Priority: P2)

Finance, customer success, sales operations, and engineering need complete traceability of how any Customer or Contact field reached its current value—including during concurrent conflicts. Every accepted change (and superseded competing conflict value) is recorded in an immutable audit log capturing what changed, who initiated it, when it changed, which system originated it, and the event or correlation identifier.

**Why this priority**: Traceability and auditability are critical for business accountability, compliance, and debugging concurrent sync behavior across two independent systems.

**Independent Test**: Apply changes from both Salesforce CRM and the Internal Business Portal (including a same-field conflict), then inspect the audit history for the record and verify every field transition and competing value is immutably recorded with complete metadata.

**Acceptance Scenarios**:

1. **Given** a field on a Customer or Contact is created or updated from either system, **When** the change is accepted, **Then** an immutable audit entry is recorded containing entity type, entity ID, field name, old value, new value, actor, change timestamp, source system, and event/correlation ID (when available).
2. **Given** a same-field conflict occurs between Salesforce CRM and the Internal Business Portal, **When** conflict resolution completes, **Then** both the winning change and the competing/superseded change remain preserved in the audit history so an operator can explain how the current value was selected.

---

### User Story 5 - Durable Outbound Synchronization, Rate Limiting, and Outage Recovery (Priority: P3)

The Internal Business Portal must continue operating smoothly even if the application restarts or Salesforce CRM experiences API throttling or an outage lasting up to six hours. Outbound synchronization jobs remain durably persisted across restarts, respect the global ceiling of 100 Salesforce API requests per second (including retries), drain backlogs smoothly once Salesforce recovers, and surface permanent validation failures for operator recovery.

**Why this priority**: Resilience against restarts, rate limits, and multi-hour outages prevents silent data loss and protects Salesforce API availability, though basic online sync (P1) and correctness guards (P2) form the prerequisite functional core.

**Independent Test**: Queue outbound portal changes while simulating an application restart, API rate-limit bursts, and a prolonged Salesforce outage, then verify zero lost jobs, strict adherence to <=100 requests/second during backlog drain, and visible/recoverable failed jobs.

**Acceptance Scenarios**:

1. **Given** outbound synchronization jobs are pending when the portal application restarts, **When** the application comes back online, **Then** all pending jobs remain persisted and are processed to Salesforce CRM without data loss.
2. **Given** Salesforce CRM is unavailable for up to 6 hours while portal users continue creating and updating records, **When** Salesforce CRM recovers, **Then** all pending outbound changes remain durable and are drained cleanly without overwhelming Salesforce CRM.
3. **Given** a large backlog of outbound jobs and retries is executing concurrently, **When** requests are dispatched to Salesforce CRM, **Then** total outbound request rate (initial attempts plus retries) never exceeds 100 requests per second.
4. **Given** an outbound update fails due to a transient timeout or temporary error vs. a permanent validation error, **When** error handling runs, **Then** transient errors are retried with controlled backoff while permanent errors are isolated without infinite retries and remain observable and recoverable by operators.

---

### Edge Cases

- **Contact synchronized before parent Customer**: What happens when a Contact creation/update webhook or outbound event references a Customer that has not yet been synchronized into the target system? The system MUST defer or sequence Contact synchronization until its parent Customer exists and is mapped, rather than creating an orphan Contact or silently dropping the Contact.
- **Partial vs. full update payloads**: What happens when an inbound webhook omits unchanged fields or includes an entire record snapshot? The system MUST diff present fields against the last-synced field state and treat omitted fields as unchanged so unchanged fields are never overwritten by stale defaults.
- **Duplicate concurrent webhooks**: What happens if two copies of the same webhook arrive simultaneously? Idempotency enforcement MUST ensure only one processes the business change.
- **Out-of-order mixed-field updates**: What happens when an older webhook updates Field A and Field B, while Field A already has a newer accepted value but Field B does not? Field-level ordering MUST reject the stale update to Field A while allowing the newer/valid update to Field B (if applicable per ordering rules).
- **Permanent validation failures**: What happens when Salesforce rejects an outbound update for a business validation rule (e.g., invalid email format or restricted status transition)? The job MUST NOT exhaust the 100 req/s budget with futile retries and MUST remain visible and actionable for operator intervention.
- **Sustained 6-hour outage backlog**: What happens if thousands of edits accumulate during a 6-hour Salesforce outage? Backlog draining MUST respect the 100 req/s cap while still accommodating new live edits.
- **Missed inbound webhooks during outages**: What happens if Salesforce CRM fails to deliver webhooks during an outage or webhook endpoint downtime? Periodic and post-outage reconciliation MUST query records modified since the last verified watermark (where supported by the target Salesforce API) and apply missed updates through the same field-level ordering and idempotency rules.
- **Record deletions or deactivations**: What happens when a Customer or Contact is soft-deleted or archived in either system? The archived/soft-deleted state MUST synchronize bidirectionally without physically deleting records, preserving cross-system ID mappings, Contact-to-Customer links, and immutable audit history. If a Customer is soft-deleted, its associated Contacts remain linked (and retain their own independent archive state unless explicitly updated).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (Inbound Synchronization)**: System MUST receive, validate, and apply Customer and Contact create and update webhook notifications from Salesforce CRM to the Internal Business Portal, rejecting malformed or invalid payloads before mutating business state.
- **FR-002 (Outbound Synchronization)**: System MUST asynchronously synchronize Customer and Contact creates and updates made in the Internal Business Portal to Salesforce CRM via its official record API so portal user operations are not blocked by Salesforce API latency or availability.
- **FR-003 (Record Lifecycle & Soft-Delete Scope)**: System MUST synchronize Customer and Contact creations, updates, and soft-delete/archive state transitions bidirectionally between both systems while preserving cross-system ID mappings, Contact-to-Customer referential links, and immutable audit history; physical hard deletions are out of scope and MUST NOT be propagated as destructive deletes.
- **FR-004 (Identifier Mapping & Referential Integrity)**: System MUST maintain a persistent bidirectional identifier mapping between each system's native Customer and Contact IDs, and MUST enforce that every synchronized Contact is associated with a valid, existing Customer in the target system.
- **FR-005 (Field-Level Change Tracking)**: System MUST track and apply updates at the individual field level by diffing incoming payloads against the last-synced field state (treating omitted fields as unchanged) so concurrent or independent updates to different fields on the same record do not overwrite one another.
- **FR-006 (Deterministic Conflict Resolution)**: When the same field on a record is updated independently in both systems prior to synchronization convergence, the system MUST apply Last-Write-Wins (LWW) based on the original source modification timestamp, with Salesforce CRM winning exact timestamp ties, converge both systems onto the winning value (propagating the winning value back to the losing system if needed), and preserve both the winning and superseded changes in immutable audit history.
- **FR-007 (Immutable Audit History)**: System MUST maintain an immutable audit log for every accepted field change (and competing superseded values during conflicts) recording entity type, entity ID, field name, old value, new value, actor, change timestamp, source system, and event ID or correlation ID where available.
- **FR-008 (Duplicate Webhook Idempotency)**: System MUST implement idempotent inbound webhook processing so delivering the same webhook event multiple times produces zero duplicate business mutations and zero duplicate outbound synchronization jobs.
- **FR-009 (Out-of-Order Webhook Protection)**: System MUST determine inbound event freshness per field using the Salesforce source modification timestamp (`SystemModstamp` / `LastModifiedDate`) compared against the field's last accepted change timestamp, rejecting stale field updates so an older event arriving late never overwrites a newer accepted field value.
- **FR-010 (Synchronization Loop Prevention)**: System MUST authenticate outbound Portal-to-Salesforce writes using a dedicated Salesforce integration user identity (`LastModifiedById`) and pair that actor check with field-level diffing against the last-synced state so echoed webhooks from sync-originated writes never trigger outbound loops while genuine concurrent user edits on other fields are still captured.
- **FR-011 (Durable Outbound Jobs)**: System MUST persist all accepted outbound synchronization work durably so no pending outbound update is lost across application restarts or crashes.
- **FR-012 (Retry, Backoff, and Failure Handling)**: System MUST handle network timeouts, Salesforce API failures, rate-limit responses, temporary outages, and permanent validation failures using controlled retry/backoff for transient errors while isolating permanent failures in an observable, operator-recoverable state.
- **FR-013 (Salesforce API Rate Limiting)**: System MUST enforce a global outbound ceiling of 100 API requests per second to Salesforce CRM across all concurrent outbound jobs and retries.
- **FR-014 (Outage Recovery & Backlog Draining)**: System MUST tolerate Salesforce CRM outages lasting up to 6 hours by persisting pending outbound updates, resuming automatically upon recovery, and draining the backlog smoothly without exceeding the 100 requests/second limit.
- **FR-015 (Scale, Peak Workload & Missed-Event Reconciliation)**: System MUST support approximately 5,000,000 Customer and Contact records, meet the 30-second synchronization latency target under moderate edit workloads (up to 20 edits/sec sustained, 50 edits/sec burst), and run periodic and post-outage modified-since reconciliation queries (counting toward the 100 req/s outbound budget) to recover Salesforce changes whose inbound webhooks were missed (with graceful alerting/degradation if a target Salesforce deployment lacks modified-since query capability).

### Key Entities *(include if feature involves data)*

- **Customer**: Shared business account managed across Salesforce CRM and the Internal Business Portal.
  - `ID`: **Required, immutable**. Each system maintains its own native primary identifier linked via a canonical Cross-System ID Mapping.
  - `Name`: **Required, non-null**. Customer display/legal name.
  - `Status`: **Required, non-null**. Customer lifecycle status (e.g., Active, Inactive).
  - `Owner`: **Required, non-null**. Assigned account owner, mapped consistently between Salesforce CRM and the Internal Business Portal.
  - `Archive / Soft-Delete State`: **Required, non-null** (default active/not deleted). Synchronized soft-deletion flag preserving record history and Contact references.
- **Contact**: Individual person associated with a Customer, managed across both systems.
  - `ID`: **Required, immutable**. Native identifier in each system linked via a canonical Cross-System ID Mapping.
  - `Full Name`: **Required, non-null**. Contact's full name.
  - `Phone`: **Optional, nullable**. Contact telephone number.
  - `Email`: **Optional, nullable**. Contact email address.
  - `City`: **Optional, nullable**. Contact city.
  - `Owner`: **Required, non-null**. Assigned contact owner, mapped consistently across both systems.
  - `Associated Customer`: **Required, non-null**. Reference to a valid existing `Customer` record (`Customer ID` resolved through the Cross-System ID Mapping).
  - `Archive / Soft-Delete State`: **Required, non-null** (default active/not deleted). Synchronized soft-deletion flag preserving record history and ID mapping.
- **Cross-System ID Mapping**: Persistent 1:1 association linking each Customer or Contact's Internal Business Portal identifier with its Salesforce CRM identifier, ensuring reliable correlation without identifier collisions.
- **Field Version State**: Per-record, per-field metadata tracking the latest accepted change timestamp/version and source origin to enable field-level updates, out-of-order rejection, and conflict detection.
- **Audit History Entry**: Immutable record capturing `entity_type`, `entity_id`, `field_name`, `old_value`, `new_value`, `actor`, `change_timestamp`, `source_system`, and `event_id` / `correlation_id`.
- **Outbound Synchronization Job**: Durable unit of pending or failed portal-to-Salesforce work tracking target entity, changed fields, retry count, error classification, and correlation metadata.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Sync Latency)**: When both systems are operational and operating within the documented workload bounds (<=20 edits/sec sustained, <=50 edits/sec burst), accepted Customer and Contact changes in either system become visible in the other system within 30 seconds.
- **SC-002 (Dataset Scale)**: Synchronization, audit history recording, and identifier mapping maintain target latency and integrity across approximately 5,000,000 Customer and Contact records.
- **SC-003 (Field Preservation)**: 100% of independent concurrent updates to different fields on the same record survive synchronization in both systems.
- **SC-004 (Conflict Determinism)**: 100% of same-field concurrent updates converge deterministically to the identical winning value in both systems, with 100% of competing updates preserved in audit history.
- **SC-005 (Idempotency & Ordering)**: Repeated webhook deliveries result in 0 duplicate business mutations or duplicate outbound jobs, and out-of-order stale events result in 0 overwrites of newer accepted field values.
- **SC-006 (Loop Freedom)**: 0 outbound portal updates trigger infinite synchronization loops upon echo webhook delivery.
- **SC-007 (Durability & Outage Recovery)**: 0 accepted outbound changes are lost across application restarts or Salesforce CRM outages lasting up to 6 hours.
- **SC-008 (Rate-Limit Compliance)**: Outbound Salesforce API request volume (including initial attempts, retries, and outage backlog draining) never exceeds 100 requests per second.
- **SC-009 (Audit Completeness)**: 100% of accepted field changes have an immutable audit entry enabling operators to trace how every field reached its current value.

## Assumptions

### Baseline Assumptions

- Both systems manage a shared set of Customers and Contacts and use a known user/owner identity mapping for the `Owner` field.
- Existing Customer and Contact records prior to go-live will have their cross-system ID mappings initialized before live two-way sync begins, or newly created records will establish mappings upon first synchronization.
- Optional Contact attributes (`Phone`, `Email`, `City`) may be null or cleared during updates; required fields (`Customer.Name`, `Customer.Status`, `Customer.Owner`, `Contact.Full Name`, `Contact.Owner`, `Contact.Associated Customer`) must remain non-null.
- Salesforce webhook delivery authenticity (such as signature or secret verification) will be validated on every inbound request.
- Neither system performs destructive physical hard deletes on synchronized Customers or Contacts; record retirement uses the synchronized soft-delete/archive state.

### Unverified Platform & Integration Constraints (Confirm Before Planning)

The following external system capabilities from the problem statement remain to be verified with the live Salesforce CRM and Internal Business Portal teams prior to architectural planning (while the local mock Salesforce API will follow the agreed webhook snapshot/timestamp, integration-user actor, and modified-since query contracts):

1. **Portal Ordering & Versioning Support (Unknown #4)**: Whether the Internal Business Portal exposes a reliable monotonic version or change timestamp per record/field for ordering outbound changes and comparing against inbound updates.
2. **Multi-Record Batch API Support (Unknown #8)**: Whether the Salesforce official record API supports updating multiple records in a single API call, which could further accelerate backlog drain after a 6-hour outage under the 100 requests/second ceiling.
3. **Modified-Since Reconciliation Query Availability in Live Salesforce (Unknown #6)**: Confirming the exact modified-since query capability/limits in the production Salesforce org (required for `FR-015` automatic missed-webhook recovery).
