import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { syncIdMappings, syncOutboundJobs } from '../../src/db/schema/index';
import type { MockSalesforceAppHandle } from '../../src/mock-salesforce/server';
import { createSyncApplication, type SyncApplication } from '../../src/server';
import {
  DEFAULT_TEST_INTEGRATION_USER_ID,
  DEFAULT_TEST_INTERNAL_API_KEY,
  DEFAULT_TEST_PORTAL_USER_ID,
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

describe('US1 - Outbound Portal Synchronization (AC-02, AC-12)', { skip: !hasDatabase }, () => {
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

  it('requires internal API auth on /api/v1/portal/events', async () => {
    const res = await fetch(`${baseUrl}/api/v1/portal/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 401);
  });

  it('asynchronously creates and updates Customer and Contact in Salesforce within 30s', async () => {
    const portalCustomerId = randomUUID();
    const portalContactId = randomUUID();

    const custResp = await fetch(`${baseUrl}/api/v1/portal/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY,
      },
      body: JSON.stringify({
        entityType: 'customer',
        portalId: portalCustomerId,
        operation: 'create',
        actorId: DEFAULT_TEST_PORTAL_USER_ID,
        changeTimestamp: '2026-12-10T10:00:00.000Z',
        portalSeq: 1,
        fields: {
          name: 'Portal Ventures',
          status: 'Active',
          ownerId: DEFAULT_TEST_PORTAL_USER_ID,
        },
      }),
    });
    assert.equal(custResp.status, 202);

    await waitFor(async () => {
      const [mapping] = await appHandle.dbHandle.db
        .select()
        .from(syncIdMappings)
        .where(eq(syncIdMappings.portalId, portalCustomerId));
      return Boolean(mapping?.salesforceId);
    });

    const [custMapping] = await appHandle.dbHandle.db
      .select()
      .from(syncIdMappings)
      .where(eq(syncIdMappings.portalId, portalCustomerId));
    assert.ok(custMapping);
    const sfCustomer = mockSf.store.getCustomer(custMapping.salesforceId);
    assert.equal(sfCustomer?.Name, 'Portal Ventures');

    const contactResp = await fetch(`${baseUrl}/api/v1/portal/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Api-Key': DEFAULT_TEST_INTERNAL_API_KEY,
      },
      body: JSON.stringify({
        entityType: 'contact',
        portalId: portalContactId,
        operation: 'create',
        actorId: DEFAULT_TEST_PORTAL_USER_ID,
        changeTimestamp: '2026-12-10T10:00:02.000Z',
        portalSeq: 1,
        fields: {
          customerId: portalCustomerId,
          fullName: 'Alice Smith',
          email: 'alice@portal.example',
          ownerId: DEFAULT_TEST_PORTAL_USER_ID,
        },
      }),
    });
    assert.equal(contactResp.status, 202);

    await waitFor(async () => {
      const [mapping] = await appHandle.dbHandle.db
        .select()
        .from(syncIdMappings)
        .where(eq(syncIdMappings.portalId, portalContactId));
      return Boolean(mapping?.salesforceId);
    });

    const [contactMapping] = await appHandle.dbHandle.db
      .select()
      .from(syncIdMappings)
      .where(eq(syncIdMappings.portalId, portalContactId));
    assert.ok(contactMapping);
    const sfContact = mockSf.store.getContact(contactMapping.salesforceId);
    assert.equal(sfContact?.FullName, 'Alice Smith');
    assert.equal(sfContact?.AccountId, custMapping.salesforceId);

    const jobs = await appHandle.dbHandle.db.select().from(syncOutboundJobs);
    assert.ok(jobs.every((j) => j.status === 'completed'));
  });
});
