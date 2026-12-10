import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FieldStatesMap } from '../../src/db/schema/index';
import { ConflictResolutionService } from '../../src/services/conflict-resolution.service';
import { FieldDiffService } from '../../src/services/field-diff.service';
import { evaluateInboundFields } from '../../src/services/inbound-sync.service';

describe('US3 Inbound Guards (Echo Suppression & Out-of-Order Protection)', () => {
  const diffService = new FieldDiffService();
  const conflictService = new ConflictResolutionService();

  it('suppresses echoed webhooks from the dedicated integration user when no fields differ', () => {
    const existing: FieldStatesMap = {
      name: {
        value: 'Portal Ventures',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'portal',
        actorId: 'portal-user-1',
      },
      status: {
        value: 'Active',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'portal',
        actorId: 'portal-user-1',
      },
    };

    const evaluation = evaluateInboundFields({
      diffService,
      conflictService,
      existingFieldStates: existing,
      incomingFields: { name: 'Portal Ventures', status: 'Active' },
      incomingModstamp: '2026-12-10T10:00:01.000Z',
      lastModifiedById: 'sf-integration-user-001',
      integrationUserId: 'sf-integration-user-001',
    });

    assert.equal(evaluation.outcome, 'ignored_echo');
    assert.deepEqual(evaluation.acceptedFields, {});
  });

  it('rejects out-of-order stale Salesforce field updates while accepting newer fields in mixed payloads', () => {
    const existing: FieldStatesMap = {
      name: {
        value: 'Newer Name',
        lastModifiedAt: '2026-12-10T10:05:00.000Z',
        sourceSystem: 'salesforce',
        actorId: 'sf-human-1',
      },
      status: {
        value: 'Active',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'salesforce',
        actorId: 'sf-human-1',
      },
    };

    // Older event for both fields -> all stale -> ignored_stale
    const allStale = evaluateInboundFields({
      diffService,
      conflictService,
      existingFieldStates: existing,
      incomingFields: { name: 'Old Name', status: 'Pending' },
      incomingModstamp: '2026-12-10T09:59:00.000Z',
      lastModifiedById: 'sf-human-1',
      integrationUserId: 'sf-integration-user-001',
    });
    assert.equal(allStale.outcome, 'ignored_stale');

    // Event at 10:02:00: newer than status (10:00:00) but older than name (10:05:00)
    const mixed = evaluateInboundFields({
      diffService,
      conflictService,
      existingFieldStates: existing,
      incomingFields: { name: 'Stale Name', status: 'Inactive' },
      incomingModstamp: '2026-12-10T10:02:00.000Z',
      lastModifiedById: 'sf-human-1',
      integrationUserId: 'sf-integration-user-001',
    });
    assert.equal(mixed.outcome, 'processed');
    assert.deepEqual(mixed.acceptedFields, { status: 'Inactive' });
  });
});
