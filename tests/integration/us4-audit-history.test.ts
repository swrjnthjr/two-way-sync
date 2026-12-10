import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { syncIdMappings } from '../../src/db/schema/index';
import { signWebhookPayload } from '../../src/middleware/verify-webhook-signature';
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

async function waitFor(condition: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('US4 - Immutable Field-Level Audit History (AC-08)', { skip: !hasDatabase }, () => {
  let appHandle: SyncApplication;
  let baseUrl: string;
  let mockSf: MockSalesforceAppHandle;
  let mockSfStop: () => Promise<void>;

  before(async () => {
    const startedMock = await startMockSalesforceForTest();
    mockSf = startedMock.mock;
    mockSfStop = startedMock.stop;

    appHandle = createSyncApplication({
      PORT: '0',
      SALESFORCE_BASE_URL: startedMock.baseUrl,
      SALESFORCE_WEBHOOK_SECRET: DEFAULT_TEST_WEBHOOK_SECRET,
      SALESFORCE_INTEGRATION_USER_ID: DEFAULT_TEST_INTEGRATION_USER_ID,
      INTERNAL_API_KEY: DEFAULT_TEST_INTERNAL_API_KEY,
      OUTBOUND_WORKER_POLL_MS: '50',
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

  it('records and serves immutable field history including competing LWW conflict entries', async () => {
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
        changeTimestamp: '2026-12-10T10:00:00.000Z',
        portalSeq: 1,
        correlationId: 'corr-create-1',
        fields: {
          name: 'Audit Corp',
          status: 'Active',
          ownerId: DEFAULT_TEST_PORTAL_USER_ID,
        },
      }),
    });

    await waitFor(async () => {
      const [m] = await appHandle.dbHandle.db
        .select()
        .from(syncIdMappings)
        .where(eq(syncIdMappings.portalId, portalId));
      return Boolean(m?.salesforceId);
    });
    const [mapping] = await appHandle.dbHandle.db
      .select()
      .from(syncIdMappings)
      .where(eq(syncIdMappings.portalId, portalId));
    assert.ok(mapping);

    // Portal updates status at 10:02:00
    await fetch(`${baseUrl}/api/v1/portal/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY,
      },
      body: JSON.stringify({
        entityType: 'customer',
        portalId,
        operation: 'update',
        actorId: DEFAULT_TEST_PORTAL_USER_ID,
        changeTimestamp: '2026-12-10T10:02:00.000Z',
        portalSeq: 2,
        correlationId: 'corr-portal-upd-2',
        fields: { status: 'Paused' },
      }),
    });

    // Competing older SF edit at 10:01:00 -> superseded in audit history
    const rawConflict = JSON.stringify({
      eventId: 'evt-audit-conflict-1',
      entityType: 'customer',
      salesforceId: mapping.salesforceId,
      systemModstamp: '2026-12-10T10:01:00.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'update',
      record: { Status: 'Churned' },
    });
    await fetch(`${baseUrl}/api/v1/webhooks/salesforce`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Salesforce-Signature': signWebhookPayload(rawConflict, DEFAULT_TEST_WEBHOOK_SECRET),
      },
      body: rawConflict,
    });

    const unauthRes = await fetch(`${baseUrl}/api/v1/audit/customer/${portalId}`);
    assert.equal(unauthRes.status, 401);

    const auditRes = await fetch(`${baseUrl}/api/v1/audit/customer/${portalId}`, {
      headers: { 'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY },
    });
    assert.equal(auditRes.status, 200);
    const entries = (await auditRes.json()) as Array<{
      fieldName: string;
      oldValue: unknown;
      newValue: unknown;
      outcome: string;
      sourceSystem: string;
      actor: string;
    }>;

    const statusEntries = entries.filter((e) => e.fieldName === 'status');
    assert.ok(statusEntries.some((e) => e.newValue === 'Paused' && e.outcome === 'accepted'));
    assert.ok(
      statusEntries.some(
        (e) =>
          e.newValue === 'Churned' &&
          e.outcome === 'conflict_lost_superseded' &&
          e.sourceSystem === 'salesforce',
      ),
    );
  });
});
