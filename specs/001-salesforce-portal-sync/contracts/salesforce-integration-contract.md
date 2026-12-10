# Salesforce Integration & Local Mock Server Contract

**Feature**: `001-salesforce-portal-sync` | **Date**: 2026-12-10

All Salesforce communication is isolated behind the `SalesforceClient` interface in `src/integrations/salesforce/`. Both the production HTTP adapter and the local Mock Salesforce Server follow this contract.

---

## 1. `SalesforceClient` Adapter Interface

```text
SalesforceClient
├── createCustomer(input, correlationId)          -> { salesforceId, systemModstamp }
├── updateCustomer(salesforceId, fields, corrId)  -> { salesforceId, systemModstamp }
├── createContact(input, correlationId)           -> { salesforceId, systemModstamp }
├── updateContact(salesforceId, fields, corrId)   -> { salesforceId, systemModstamp }
├── getCustomer(salesforceId)                     -> SalesforceCustomerRecord | null
├── getContact(salesforceId)                      -> SalesforceContactRecord | null
└── queryModifiedSince(entityType, since, cursor) -> { records, nextCursor, hasMore, supported }
```

### Mandatory Adapter Invariants

1. **Global Rate Limiter Wrapping**: Every outbound method acquires a permit from the shared `GlobalRateLimiter` (ceiling: `100` requests/second across all workers, retries, conflict write-backs, and reconciliation queries) **before** issuing an HTTP request.
2. **Integration Actor Authentication**: All outbound writes authenticate as the configured `SALESFORCE_INTEGRATION_USER_ID` so Salesforce stamps `LastModifiedById = SALESFORCE_INTEGRATION_USER_ID` on resulting records and echo webhooks.
3. **Structured Error Classification**:
   - `429 Too Many Requests` → `RateLimitError` (transient; carries `retryAfterMs`).
   - `500–599` / network timeout / connection refused → `TransientIntegrationError` (transient; triggers backoff & circuit breaker).
   - `400` / `404` / `422` validation or schema errors → `PermanentValidationError` (non-retryable; moves job to `dead_letter`).
4. **Graceful Unsupported Query Handling**: If a live Salesforce org does not support `queryModifiedSince`, the adapter returns `{ supported: false, ... }` (logging/updating `sync_checkpoints.last_run_status = 'unsupported'`) rather than throwing fatal retry loops.

---

## 2. Mock Salesforce Server Endpoints (Local Development & Integration Testing)

Used exclusively in development and automated `node --test` integration suites to simulate realistic Salesforce behavior, outages, and rate limits:

| Method & Path | Purpose |
| ------------- | ------- |
| `POST /mock-salesforce/sobjects/Account` | Create Customer; enforces required fields (`Name`, `Status`, `OwnerId`), stamps `SystemModstamp` & `LastModifiedById`, optionally emits signed webhook |
| `PATCH /mock-salesforce/sobjects/Account/:id` | Field-level Customer update (including soft-delete `IsDeleted`) |
| `GET /mock-salesforce/sobjects/Account/:id` | Retrieve Customer snapshot |
| `POST /mock-salesforce/sobjects/Contact` | Create Contact; validates `AccountId` exists (else `400`), stamps `SystemModstamp` & `LastModifiedById` |
| `PATCH /mock-salesforce/sobjects/Contact/:id` | Field-level Contact update (including soft-delete `IsDeleted`) |
| `GET /mock-salesforce/sobjects/Contact/:id` | Retrieve Contact snapshot |
| `GET /mock-salesforce/query/modified-since` | Paginated modified-since query (`entityType`, `since`, `cursor`) for reconciliation testing |
| `POST /mock-salesforce/admin/faults` | Test control endpoint to inject `503` outages, `429` throttling, artificial latency, `400` validation failures, or suppress webhook delivery (to test reconciliation) |
| `GET /mock-salesforce/admin/metrics` | Returns recorded per-second outbound request counts for verifying strict `<= 100 req/s` compliance |
