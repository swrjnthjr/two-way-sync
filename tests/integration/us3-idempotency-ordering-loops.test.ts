import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  contacts,
  customers,
  syncInboundEvents,
  syncOutboundJobs,
} from '../../src/db/schema/index';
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

describe('US3 - Idempotency, Ordering, Loop Prevention & Deferred Contacts (AC-05, AC-06, AC-07)', { skip: !hasDatabase }, () => {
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
      DEFERRED_INBOUND_POLL_MS: '100',
      DEFERRED_INBOUND_MAX_ATTEMPTS: '3',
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

  it('deduplicates repeated webhooks and rejects older out-of-order updates (AC-05, AC-06)', async () => {
    const evt = {
      eventId: 'evt-dup-1',
      entityType: 'customer',
      salesforceId: '001DUP000000001',
      systemModstamp: '2026-12-10T10:05:00.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'create',
      record: {
        Name: 'Fresh Name',
        Status: 'Active',
        OwnerId: DEFAULT_TEST_SF_HUMAN_USER_ID,
      },
    };

    const r1 = await postSignedWebhook(evt);
    const b1 = (await r1.json()) as { status: string; portalId: string };
    assert.equal(b1.status, 'processed');

    // Duplicate delivery
    const r2 = await postSignedWebhook(evt);
    const b2 = (await r2.json()) as { status: string };
    assert.equal(b2.status, 'duplicate');

    // Older out-of-order webhook
    const r3 = await postSignedWebhook({
      eventId: 'evt-older-1',
      entityType: 'customer',
      salesforceId: '001DUP000000001',
      systemModstamp: '2026-12-10T10:01:00.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'update',
      record: { Name: 'Stale Name' },
    });
    const b3 = (await r3.json()) as { status: string };
    assert.equal(b3.status, 'ignored_stale');

    const [cust] = await appHandle.dbHandle.db
      .select()
      .from(customers)
      .where(eq(customers.id, b1.portalId));
    assert.equal(cust?.name, 'Fresh Name');
  });

  it('suppresses echo webhooks generated after outbound Portal writes without looping (AC-07)', async () => {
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
          name: 'Loop Free Corp',
          status: 'Active',
          ownerId: DEFAULT_TEST_PORTAL_USER_ID,
        },
      }),
    });

    await waitFor(async () => {
      const events = await appHandle.dbHandle.db.select().from(syncInboundEvents);
      return events.some((e) => e.status === 'ignored_echo');
    });

    const jobs = await appHandle.dbHandle.db.select().from(syncOutboundJobs);
    assert.equal(jobs.length, 1);
  });

  it('defers Contact webhook until parent Customer arrives and fails after 3 retries if missing', async () => {
    // Case 1: Parent Customer arrives after Contact was deferred
    const contactRes = await postSignedWebhook({
      eventId: 'evt-deferred-contact-1',
      entityType: 'contact',
      salesforceId: '003DEF000000001',
      systemModstamp: '2026-12-10T10:00:05.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'create',
      record: {
        AccountId: '001DEF000000001',
        FullName: 'Deferred Contact',
        OwnerId: DEFAULT_TEST_SF_HUMAN_USER_ID,
      },
    });
    const contactBody = (await contactRes.json()) as { status: string };
    assert.equal(contactBody.status, 'deferred');

    // Now parent Customer arrives
    await postSignedWebhook({
      eventId: 'evt-parent-cust-1',
      entityType: 'customer',
      salesforceId: '001DEF000000001',
      systemModstamp: '2026-12-10T10:00:00.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'create',
      record: {
        Name: 'Late Parent Corp',
        Status: 'Active',
        OwnerId: DEFAULT_TEST_SF_HUMAN_USER_ID,
      },
    });

    await waitFor(async () => {
      const rows = await appHandle.dbHandle.db.select().from(contacts);
      return rows.some((c) => c.fullName === 'Deferred Contact');
    });

    // Case 2: Orphan Contact whose parent never arrives fails after 3 retries
    await postSignedWebhook({
      eventId: 'evt-orphan-contact-1',
      entityType: 'contact',
      salesforceId: '003ORPHAN00001',
      systemModstamp: '2026-12-10T10:00:05.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'create',
      record: {
        AccountId: '001NEVEREXISTS',
        FullName: 'Orphan Contact',
        OwnerId: DEFAULT_TEST_SF_HUMAN_USER_ID,
      },
    });

    await waitFor(async () => {
      const [ev] = await appHandle.dbHandle.db
        .select()
        .from(syncInboundEvents)
        .where(eq(syncInboundEvents.eventId, 'evt-orphan-contact-1'));
      return ev?.status === 'failed' && ev.attemptCount === 3;
    }, 8000);
  });
});
