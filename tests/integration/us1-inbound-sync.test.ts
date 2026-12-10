import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { contacts, customers, syncIdMappings } from '../../src/db/schema/index';
import { signWebhookPayload } from '../../src/middleware/verify-webhook-signature';
import { createSyncApplication, type SyncApplication } from '../../src/server';
import {
  DEFAULT_TEST_INTEGRATION_USER_ID,
  DEFAULT_TEST_INTERNAL_API_KEY,
  DEFAULT_TEST_SF_HUMAN_USER_ID,
  DEFAULT_TEST_WEBHOOK_SECRET,
  resetDatabase,
  seedDefaultUserMappings,
  startMockSalesforceForTest,
} from '../helpers/test-harness';

const hasDatabase = Boolean(process.env.DATABASE_URL);

describe('US1 - Inbound Salesforce Webhook Synchronization (AC-01)', { skip: !hasDatabase }, () => {
  let appHandle: SyncApplication;
  let baseUrl: string;
  let mockSfStop: () => Promise<void>;

  before(async () => {
    const mockSf = await startMockSalesforceForTest();
    mockSfStop = mockSf.stop;
    appHandle = createSyncApplication({
      PORT: '0',
      SALESFORCE_BASE_URL: mockSf.baseUrl,
      SALESFORCE_WEBHOOK_SECRET: DEFAULT_TEST_WEBHOOK_SECRET,
      SALESFORCE_INTEGRATION_USER_ID: DEFAULT_TEST_INTEGRATION_USER_ID,
      INTERNAL_API_KEY: DEFAULT_TEST_INTERNAL_API_KEY,
    });
    const started = await appHandle.startHttpServer(0);
    baseUrl = started.baseUrl;
  });

  beforeEach(async () => {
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

  it('rejects missing or invalid HMAC signatures with 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/webhooks/salesforce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 401);
  });

  it('creates, updates, and soft-deletes a Customer and Contact from Salesforce webhooks', async () => {
    const t1 = '2026-12-10T10:00:00.000Z';
    const custWebhook = await postSignedWebhook({
      eventId: 'evt-cust-create-1',
      entityType: 'customer',
      salesforceId: '001SF0000000001',
      systemModstamp: t1,
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'create',
      record: {
        Name: 'Acme Corp',
        Status: 'Active',
        OwnerId: DEFAULT_TEST_SF_HUMAN_USER_ID,
        IsDeleted: false,
      },
    });
    assert.equal(custWebhook.status, 200);
    const custBody = (await custWebhook.json()) as { status: string; portalId: string };
    assert.equal(custBody.status, 'processed');
    assert.ok(custBody.portalId);

    const [portalCust] = await appHandle.dbHandle.db
      .select()
      .from(customers)
      .where(eq(customers.id, custBody.portalId));
    assert.equal(portalCust?.name, 'Acme Corp');
    assert.equal(portalCust?.status, 'Active');
    assert.equal(portalCust?.isDeleted, false);

    const t2 = '2026-12-10T10:00:05.000Z';
    const contactWebhook = await postSignedWebhook({
      eventId: 'evt-contact-create-1',
      entityType: 'contact',
      salesforceId: '003SF0000000001',
      systemModstamp: t2,
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'create',
      record: {
        AccountId: '001SF0000000001',
        FullName: 'Jane Doe',
        Email: 'jane@acme.example',
        Phone: '+1-555-0100',
        City: 'Austin',
        OwnerId: DEFAULT_TEST_SF_HUMAN_USER_ID,
      },
    });
    assert.equal(contactWebhook.status, 200);
    const contactBody = (await contactWebhook.json()) as { status: string; portalId: string };
    assert.equal(contactBody.status, 'processed');

    const [portalContact] = await appHandle.dbHandle.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, contactBody.portalId));
    assert.equal(portalContact?.fullName, 'Jane Doe');
    assert.equal(portalContact?.customerId, custBody.portalId);
    assert.equal(portalContact?.city, 'Austin');

    // Soft-delete Contact via delete operation
    const t3 = '2026-12-10T10:00:10.000Z';
    const deleteWebhook = await postSignedWebhook({
      eventId: 'evt-contact-delete-1',
      entityType: 'contact',
      salesforceId: '003SF0000000001',
      systemModstamp: t3,
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'delete',
      record: {},
    });
    assert.equal(deleteWebhook.status, 200);

    const [deletedContact] = await appHandle.dbHandle.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, contactBody.portalId));
    assert.equal(deletedContact?.isDeleted, true);
    assert.equal(deletedContact?.customerId, custBody.portalId);

    const mappings = await appHandle.dbHandle.db.select().from(syncIdMappings);
    assert.equal(mappings.length, 2);
  });

  it('throws ValidationError (400) when webhook references an unmapped Owner', async () => {
    const res = await postSignedWebhook({
      eventId: 'evt-bad-owner-1',
      entityType: 'customer',
      salesforceId: '001SF0000000099',
      systemModstamp: '2026-12-10T10:01:00.000Z',
      lastModifiedById: DEFAULT_TEST_SF_HUMAN_USER_ID,
      operation: 'create',
      record: {
        Name: 'Unknown Owner Corp',
        Status: 'Active',
        OwnerId: 'sf-unknown-user',
      },
    });
    assert.equal(res.status, 400);
  });
});
