import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { customers, syncIdMappings } from '../../src/db/schema/index';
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

describe('US2 - Field-Level Merging & LWW Conflicts (AC-03, AC-04)', { skip: !hasDatabase }, () => {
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

  async function postSignedWebhook(payload: Record<string, unknown>): Promise<Response> {
    const raw = JSON.stringify(payload);
    return fetch(`${baseUrl}/api/v1/webhooks/salesforce`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Salesforce-Signature': signWebhookPayload(raw, DEFAULT_TEST_WEBHOOK_SECRET),
      },
      body: raw,
    });
  }

  it('preserves concurrent updates to different fields across both systems (AC-03)', async () => {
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
        fields: {
          name: 'Original Name',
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

    // Concurrent: Salesforce updates Name (emitting webhook); Portal updates Status
    const sfPatchRes = await fetch(`${mockSfBaseUrl}/sobjects/Account/${mapping.salesforceId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Salesforce-Actor-Id': DEFAULT_TEST_SF_HUMAN_USER_ID,
      },
      body: JSON.stringify({
        Name: 'SF Updated Name',
        _systemModstamp: '2026-12-10T10:01:00.000Z',
      }),
    });
    assert.equal(sfPatchRes.status, 200);

    await appHandle.dbHandle.db
      .update(customers)
      .set({ status: 'Inactive' })
      .where(eq(customers.id, portalId));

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
        changeTimestamp: '2026-12-10T10:01:01.000Z',
        portalSeq: 2,
        fields: {
          status: 'Inactive',
        },
      }),
    });

    await waitFor(async () => {
      const sf = mockSf.store.getCustomer(mapping.salesforceId);
      const [cust] = await appHandle.dbHandle.db
        .select()
        .from(customers)
        .where(eq(customers.id, portalId));
      return sf?.Status === 'Inactive' && cust?.name === 'SF Updated Name';
    });

    const [portalCust] = await appHandle.dbHandle.db
      .select()
      .from(customers)
      .where(eq(customers.id, portalId));
    const sfCust = mockSf.store.getCustomer(mapping.salesforceId);

    assert.equal(portalCust?.name, 'SF Updated Name');
    assert.equal(portalCust?.status, 'Inactive');
    assert.equal(sfCust?.Name, 'SF Updated Name');
    assert.equal(sfCust?.Status, 'Inactive');
  });

  it('converges deterministically via LWW and issues convergence write-back when Portal wins (AC-04)', async () => {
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
        fields: {
          name: 'Base Co',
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

    // Newer Portal edit at 10:02:00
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
        fields: { status: 'PortalWinner' },
      }),
    });

    // Older Salesforce edit at 10:01:30 arrives later -> Portal wins LWW and converges SF
    await postSignedWebhook({
      eventId: 'evt-lww-older-sf',
      entityType: 'customer',
      salesforceId: mapping.salesforceId,
      systemModstamp: '2026-12-10T10:01:30.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'update',
      record: { Status: 'OlderSFVal' },
    });

    await waitFor(async () => {
      const sf = mockSf.store.getCustomer(mapping.salesforceId);
      return sf?.Status === 'PortalWinner';
    });

    const sfCust = mockSf.store.getCustomer(mapping.salesforceId);
    assert.equal(sfCust?.Status, 'PortalWinner');
  });
});
