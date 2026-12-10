import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  customers,
  syncIdMappings,
  syncOutboundJobs,
} from '../../src/db/schema/index';
import type { MockSalesforceAppHandle } from '../../src/mock-salesforce/server';
import { createSyncApplication, type SyncApplication } from '../../src/server';
import {
  DEFAULT_TEST_INTEGRATION_USER_ID,
  DEFAULT_TEST_INTERNAL_API_KEY,
  DEFAULT_TEST_PORTAL_USER_ID,
  DEFAULT_TEST_SF_HUMAN_USER_ID,
  DEFAULT_TEST_WEBHOOK_SECRET,
  resetDatabase,
  seedDefaultUserMappings,
  startMockSalesforceForTest,
} from '../helpers/test-harness';

const hasDatabase = Boolean(process.env.DATABASE_URL);

async function waitFor(condition: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('US5 - Durability, Outage Recovery, Rate Limit & Reconciliation (AC-09, AC-10, AC-11)', { skip: !hasDatabase }, () => {
  let appHandle: SyncApplication;
  let baseUrl: string;
  let mockSfBaseUrl: string;
  let mockSf: MockSalesforceAppHandle;
  let mockSfStop: () => Promise<void>;

  before(async () => {
    const startedMock = await startMockSalesforceForTest();
    mockSf = startedMock.mock;
    mockSfBaseUrl = startedMock.baseUrl;
    mockSfStop = startedMock.stop;

    appHandle = createSyncApplication({
      PORT: '0',
      SALESFORCE_BASE_URL: mockSfBaseUrl,
      SALESFORCE_WEBHOOK_SECRET: DEFAULT_TEST_WEBHOOK_SECRET,
      SALESFORCE_INTEGRATION_USER_ID: DEFAULT_TEST_INTEGRATION_USER_ID,
      INTERNAL_API_KEY: DEFAULT_TEST_INTERNAL_API_KEY,
      SALESFORCE_RATE_LIMIT_RPS: '15',
      OUTBOUND_WORKER_POLL_MS: '40',
      OUTBOUND_JOB_MAX_ATTEMPTS: '6',
      CIRCUIT_BREAKER_FAILURE_THRESHOLD: '2',
      CIRCUIT_BREAKER_RESET_TIMEOUT_MS: '500',
    });
    const started = await appHandle.startHttpServer(0);
    baseUrl = started.baseUrl;
    mockSf.setWebhookTargetUrl(`${baseUrl}/api/v1/webhooks/salesforce`);
    appHandle.startWorkers();
  });

  beforeEach(async () => {
    mockSf.store.reset();
    await resetDatabase(appHandle.dbHandle.db);
    await seedDefaultUserMappings(appHandle.dbHandle.db);
  });

  after(async () => {
    await appHandle.stop();
    await mockSfStop();
  });

  it('survives outage + application restart and drains backlog within rate limit (AC-09, AC-10, AC-11)', async () => {
    mockSf.store.setFaults({ outageStatus: 503 });

    const portalIds = Array.from({ length: 12 }, () => randomUUID());
    for (const [idx, portalId] of portalIds.entries()) {
      const res = await fetch(`${baseUrl}/api/v1/portal/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY,
        },
        body: JSON.stringify({
          entityType: 'customer',
          portalId,
          operation: 'create',
          actorId: DEFAULT_TEST_PORTAL_USER_ID,
          changeTimestamp: `2026-12-10T10:00:${String(idx).padStart(2, '0')}.000Z`,
          portalSeq: 1,
          fields: {
            name: `Resilient Co ${idx}`,
            status: 'Active',
            ownerId: DEFAULT_TEST_PORTAL_USER_ID,
          },
        }),
      });
      assert.equal(res.status, 202);
    }

    // Wait briefly so circuit breaker opens during 503 outage
    await waitFor(async () => appHandle.circuitBreaker.getState() === 'OPEN', 3000);

    // Simulate application restart while jobs are persisted in PostgreSQL
    await appHandle.stop();
    mockSf.store.setFaults({ outageStatus: null, throttleEveryN: 4 });

    appHandle = createSyncApplication({
      PORT: '0',
      SALESFORCE_BASE_URL: mockSfBaseUrl,
      SALESFORCE_WEBHOOK_SECRET: DEFAULT_TEST_WEBHOOK_SECRET,
      SALESFORCE_INTEGRATION_USER_ID: DEFAULT_TEST_INTEGRATION_USER_ID,
      INTERNAL_API_KEY: DEFAULT_TEST_INTERNAL_API_KEY,
      SALESFORCE_RATE_LIMIT_RPS: '15',
      OUTBOUND_WORKER_POLL_MS: '40',
      OUTBOUND_JOB_MAX_ATTEMPTS: '8',
      CIRCUIT_BREAKER_FAILURE_THRESHOLD: '3',
      CIRCUIT_BREAKER_RESET_TIMEOUT_MS: '500',
    });
    const restarted = await appHandle.startHttpServer(0);
    baseUrl = restarted.baseUrl;
    mockSf.setWebhookTargetUrl(`${baseUrl}/api/v1/webhooks/salesforce`);
    appHandle.startWorkers();

    await waitFor(async () => {
      const mappings = await appHandle.dbHandle.db.select().from(syncIdMappings);
      return mappings.length === portalIds.length;
    }, 10000);

    const metrics = mockSf.store.getMetrics();
    assert.ok(
      metrics.maxRequestsPerSecond <= 15,
      `Expected <= 15 req/s, saw ${metrics.maxRequestsPerSecond}`,
    );
  });

  it('isolates permanent 400 validation errors to dead_letter and supports operator replay', async () => {
    mockSf.store.setFaults({ validationErrorNext: true });
    const portalId = randomUUID();

    await fetch(`${baseUrl}/api/v1/portal/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY,
      },
      body: JSON.stringify({
        entityType: 'customer',
        portalId,
        operation: 'create',
        actorId: DEFAULT_TEST_PORTAL_USER_ID,
        changeTimestamp: '2026-12-10T10:05:00.000Z',
        portalSeq: 1,
        fields: {
          name: 'Dead Letter Co',
          status: 'Active',
          ownerId: DEFAULT_TEST_PORTAL_USER_ID,
        },
      }),
    });

    await waitFor(async () => {
      const [job] = await appHandle.dbHandle.db
        .select()
        .from(syncOutboundJobs)
        .where(eq(syncOutboundJobs.portalId, portalId));
      return job?.status === 'dead_letter';
    });

    const dlListRes = await fetch(`${baseUrl}/api/v1/jobs/dead-letter`, {
      headers: { 'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY },
    });
    assert.equal(dlListRes.status, 200);
    const deadLetters = (await dlListRes.json()) as Array<{ id: number; portalId: string }>;
    const job = deadLetters.find((j) => j.portalId === portalId);
    assert.ok(job);

    const replayRes = await fetch(`${baseUrl}/api/v1/jobs/dead-letter/${job.id}/replay`, {
      method: 'POST',
      headers: { 'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY },
    });
    assert.equal(replayRes.status, 200);

    await waitFor(async () => {
      const [m] = await appHandle.dbHandle.db
        .select()
        .from(syncIdMappings)
        .where(eq(syncIdMappings.portalId, portalId));
      return Boolean(m?.salesforceId);
    });
  });

  it('recovers missed Salesforce updates via modified-since reconciliation', async () => {
    mockSf.store.setFaults({ suppressWebhooks: true });
    const { record } = mockSf.store.createCustomer(
      {
        Name: 'Missed Webhook Corp',
        Status: 'Active',
        OwnerId: DEFAULT_TEST_SF_HUMAN_USER_ID,
      },
      DEFAULT_TEST_SF_HUMAN_USER_ID,
    );

    const triggerRes = await fetch(`${baseUrl}/api/v1/reconciliation/trigger`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY,
      },
      body: JSON.stringify({
        entityType: 'customer',
        since: new Date(Date.now() - 60_000).toISOString(),
      }),
    });
    assert.equal(triggerRes.status, 202);

    const [mapping] = await appHandle.dbHandle.db
      .select()
      .from(syncIdMappings)
      .where(eq(syncIdMappings.salesforceId, record.Id));
    assert.ok(mapping);

    const [cust] = await appHandle.dbHandle.db
      .select()
      .from(customers)
      .where(eq(customers.id, mapping.portalId));
    assert.equal(cust?.name, 'Missed Webhook Corp');
  });
});
