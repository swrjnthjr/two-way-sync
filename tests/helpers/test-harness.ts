import { sql } from 'drizzle-orm';
import type { Database } from '../../src/db/client';
import { userMappings } from '../../src/db/schema/index';
import { createMockSalesforceApp, type MockSalesforceAppHandle } from '../../src/mock-salesforce/server';

export const DEFAULT_TEST_WEBHOOK_SECRET = 'test-webhook-secret-1234';
export const DEFAULT_TEST_INTERNAL_API_KEY = 'test-internal-api-key-1234';
export const DEFAULT_TEST_INTEGRATION_USER_ID = 'sf-integration-user-001';
export const DEFAULT_TEST_SF_HUMAN_USER_ID = 'sf-sales-user-001';
export const DEFAULT_TEST_PORTAL_USER_ID = 'portal-user-001';

export async function resetDatabase(db: Database): Promise<void> {
  await db.execute(sql`
    TRUNCATE TABLE
      sync_audit_logs,
      sync_outbound_jobs,
      sync_inbound_events,
      sync_record_states,
      sync_id_mappings,
      sync_checkpoints,
      user_mappings,
      contacts,
      customers
    RESTART IDENTITY CASCADE
  `);
}

export async function seedDefaultUserMappings(db: Database): Promise<void> {
  await db
    .insert(userMappings)
    .values([
      {
        portalUserId: DEFAULT_TEST_PORTAL_USER_ID,
        salesforceUserId: DEFAULT_TEST_SF_HUMAN_USER_ID,
        displayName: 'Primary Sales & CS Owner',
      },
      {
        portalUserId: 'portal-user-002',
        salesforceUserId: 'sf-sales-user-002',
        displayName: 'Secondary Owner',
      },
    ])
    .onConflictDoNothing();
}

export async function startMockSalesforceForTest(): Promise<{
  mock: MockSalesforceAppHandle;
  baseUrl: string;
  stop: () => Promise<void>;
}> {
  const mock = createMockSalesforceApp({
    webhookSecret: DEFAULT_TEST_WEBHOOK_SECRET,
    defaultHumanActorId: DEFAULT_TEST_SF_HUMAN_USER_ID,
  });
  const started = await mock.start(0);
  return {
    mock,
    baseUrl: started.baseUrl,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        started.server.close((err) => (err ? reject(err) : resolve()));
        started.server.closeAllConnections?.();
      }),
  };
}
